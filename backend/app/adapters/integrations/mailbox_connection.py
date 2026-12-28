"""One bounded, TLS-authenticated mailbox operation per session."""

import asyncio
import imaplib
import ipaddress
import re
import smtplib
import socket
import ssl
import time
from contextlib import contextmanager, suppress

from app.adapters.mcp.client import is_private_address
from app.infra.execution.network import exact_domain
from app.ports.integrations import IntegrationProviderError

MAX_MESSAGE = 10 * 1024 * 1024
_TIMEOUT = 25
_DENIED = "Mailbox server is not allowed."
_AUTH = "Mailbox authentication failed."


class _Session:
    def __init__(self):
        self.deadline = time.monotonic() + _TIMEOUT
        self.uncertain = False
        self.sock = None

    def check(self):
        remaining = self.deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError
        return min(remaining, 10)

    def cancel(self):
        # Cancelling to_thread alone cannot stop an ongoing socket read.
        self.deadline = 0
        if self.sock is not None:
            with suppress(OSError):
                self.sock.shutdown(socket.SHUT_RDWR)

    def connect(self, host, port, *, tls):
        try:
            exact_domain(host)
        except ValueError:
            raise IntegrationProviderError(_DENIED, reason="server_denied") from None
        addresses = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
        if not addresses or any(
            is_private_address(str(row[4][0]))
            or (
                row[0] == socket.AF_INET6
                and ipaddress.IPv6Address(str(row[4][0])).is_site_local
            )
            for row in addresses
        ):
            raise IntegrationProviderError(_DENIED, reason="server_denied")

        # Pin the checked numeric address; use the domain only for SNI and PKI.
        all_timed_out = True
        for family, _, _, _, address in addresses[:4]:
            sock = socket.socket(family, socket.SOCK_STREAM)
            self.sock = sock
            try:
                sock.settimeout(self.check())
                sock.connect(address)
            except OSError as exc:
                if not isinstance(exc, TimeoutError):
                    all_timed_out = False
                sock.close()
                continue
            if tls:
                self.sock = ssl.create_default_context().wrap_socket(
                    sock, server_hostname=host
                )
            return self.sock
        if all_timed_out:
            raise TimeoutError
        raise ConnectionError


async def run(operation, *args):
    session = _Session()
    try:
        async with asyncio.timeout(_TIMEOUT):
            return await asyncio.to_thread(operation, session, *args)
    except IntegrationProviderError:
        raise
    except asyncio.CancelledError:
        session.cancel()
        raise
    except Exception as exc:
        # Library exceptions can contain arbitrary server data or account details.
        session.cancel()
        reason = None
        if isinstance(exc, TimeoutError):
            reason = "timeout"
        elif isinstance(exc, ssl.SSLCertVerificationError):
            reason = "tls_verification"
        elif isinstance(exc, (ConnectionError, socket.gaierror)):
            reason = "connection"
        raise IntegrationProviderError(
            "Mailbox operation failed.", uncertain=session.uncertain, reason=reason
        ) from None
    finally:
        if session.sock is not None:
            with suppress(OSError):
                session.sock.close()


def quoted(value: str) -> str:
    if not value or re.search(r"[\x00-\x1f\x7f]", value):
        raise ValueError
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


class _Imap(imaplib.IMAP4_SSL):
    def __init__(self, session, host):
        self.session = session
        self.remaining = MAX_MESSAGE + 2 * 1024 * 1024
        self.lines = 5000
        super().__init__(host, 993, timeout=session.check())

    def _create_socket(self, timeout):
        return self.session.connect(self.host, self.port, tls=True)

    def _log(self, line):
        # imaplib's default debug ring otherwise retains LOGIN arguments.
        pass

    def read(self, size):
        # An unsolicited IMAP literal may declare any size. Check before reading.
        if size > MAX_MESSAGE or size > self.remaining:
            raise IntegrationProviderError(
                "Mailbox message exceeds the size limit.",
                uncertain=self.session.uncertain,
            )
        self.remaining -= size
        return super().read(size)

    def readline(self):
        self.session.check()
        self.lines -= 1
        if self.lines < 0:
            raise ValueError
        line = super().readline()
        self.remaining -= len(line)
        if self.remaining < 0:
            raise ValueError
        return line

    def send(self, data):
        self.session.check()
        super().send(data)

    def identify(self):
        # NetEase requires RFC 2971 ID. imaplib has no ID command; avoid
        # changing its process-wide command registry for unrelated sessions.
        if "ID" in self.capabilities:
            tag = self._new_tag()
            self.send(tag + b' ID ("name" "NexaFlow")\r\n')
            self._command_complete("ID", tag)


@contextmanager
def imap(session, account):
    client = _Imap(session, account["imap_host"])
    try:
        user = quoted(account["email"])
        password = account["password"]
        quoted(password)
        try:
            client.login(user, password)
        except imaplib.IMAP4.abort:
            raise
        except imaplib.IMAP4.error as exc:
            if "AUTHENTICATIONFAILED" in str(exc).upper():
                raise IntegrationProviderError(
                    _AUTH, unauthorized=True, reason="imap_authentication"
                ) from None
            raise
        client.identify()
        yield client
    finally:
        # CLOSE can expunge unrelated messages marked as deleted by other clients.
        with suppress(OSError):
            client.shutdown()


class _Replies:
    """Bound the aggregate SMTP response, including continuation lines."""

    def __init__(self, stream):
        self.stream = stream
        self.remaining = 64 * 1024

    def readline(self, size):
        data = self.stream.readline(size)
        self.remaining -= len(data)
        if self.remaining < 0:
            raise ValueError
        return data

    def close(self):
        self.stream.close()


class _Smtp(smtplib.SMTP):
    def __init__(self, session, host, port):
        self.session = session
        super().__init__(
            host, port, local_hostname="[127.0.0.1]", timeout=session.check()
        )

    def _get_socket(self, host, port, timeout):
        return self.session.connect(host, port, tls=port == 465)

    def getreply(self):
        if self.file is None:
            if self.sock is None:
                raise smtplib.SMTPServerDisconnected
            self.file = _Replies(self.sock.makefile("rb"))
        return super().getreply()

    def send(self, s):
        self.session.check()
        # smtplib submits DATA as a single dot-terminated block after 354.
        if isinstance(s, bytes) and s.endswith(b"\r\n.\r\n"):
            self.session.uncertain = True
        super().send(s)


@contextmanager
def smtp(session, account):
    port = account["smtp_port"]
    if port not in (465, 587):
        raise IntegrationProviderError(_DENIED, reason="server_denied")
    client = _Smtp(session, account["smtp_host"], port)
    try:
        if port == 587:
            client.starttls(context=ssl.create_default_context())
            session.sock = client.sock
        try:
            client.login(account["email"], account["password"])
        except smtplib.SMTPAuthenticationError as exc:
            raise IntegrationProviderError(
                _AUTH, unauthorized=exc.smtp_code == 535, reason="smtp_authentication"
            ) from None
        yield client
    finally:
        with suppress(OSError):
            client.close()
