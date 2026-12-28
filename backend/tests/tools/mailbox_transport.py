"""Drive imaplib and smtplib against scripted TLS sockets, never live accounts."""

import asyncio
import io
import socket
import ssl
import threading
import unittest
from email import policy
from email.message import EmailMessage
from unittest.mock import Mock, call, patch

from app.adapters.integrations import mailbox
from app.adapters.integrations import mailbox_connection as connection
from app.adapters.integrations import mailbox_mime as mime
from app.ports.integrations import IntegrationProviderError

ACCOUNT = {
    "email": "me@example.org",
    "password": "private-code",
    "imap_host": "imap.example.org",
    "smtp_host": "smtp.example.org",
    "smtp_port": 465,
}
OUTGOING = {"to": "friend@example.org", "subject": "重要", "body": "你好"}
LOGIN = (
    b"* OK IMAP ready\r\n* CAPABILITY IMAP4rev1 ID MOVE\r\n"
    b"A0 OK capabilities\r\n"
    # Advertise capabilities at login so imaplib can refresh them without another command.
    b"A1 OK [CAPABILITY IMAP4rev1 ID MOVE] login\r\nA2 OK id\r\n"
)
SELECT = b"* 2 EXISTS\r\n* OK [UIDVALIDITY 56] IDs\r\nA3 OK selected\r\n"
SMTP = b"220 ready\r\n250-fake\r\n250 AUTH PLAIN\r\n235 accepted\r\n"
RECIPIENT = b"250 sender\r\n250 recipient\r\n354 send mail\r\n"
HEADER = (
    b"From: Friend <friend@example.org>\r\nTo: me@example.org\r\n"
    b"Subject: Hello\r\nMessage-ID: <mail@example.org>\r\n\r\n"
)


def fetch(payload, tag=4):
    return (
        b"* 2 FETCH (FLAGS () BODY[] {"
        + str(len(payload)).encode()
        + b"}\r\n"
        + payload
        + b" UID 42)\r\nA"
        + str(tag).encode()
        + b" OK fetched\r\n"
    )


class MailboxTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.enterContext(patch("imaplib.Int2AP", return_value=b"A"))
        self.sockets = self.enterContext(
            patch.object(connection, "socket", wraps=socket)
        )
        self.sockets.SOCK_STREAM = socket.SOCK_STREAM
        self.sockets.gaierror = socket.gaierror
        self.sockets.getaddrinfo.side_effect = lambda host, port, **_: [
            (socket.AF_INET, socket.SOCK_STREAM, 0, "", ("1.1.1.1", port)),
        ]
        self.tls = self.enterContext(patch.object(connection, "ssl"))
        self.tls.SSLCertVerificationError = ssl.SSLCertVerificationError
        self.wrap = self.tls.create_default_context.return_value.wrap_socket
        self.wrap.side_effect = lambda sock, **_: sock
        self.streams = []
        self.sockets.socket.side_effect = lambda *_: self.streams.pop(0)

    def server(self, *scripts):
        sock = Mock()
        streams = [io.BytesIO(script) for script in scripts]
        sock.makefile.side_effect = streams
        # Python 3.14 imaplib reads directly from the TLS socket.
        if streams:
            sock.recv.side_effect = streams[0].read
        self.streams.append(sock)
        return sock

    @staticmethod
    def sent(sock):
        return b"".join(entry.args[0] for entry in sock.sendall.call_args_list)

    async def test_verify_login_only_implicit_tls_with_pinned_ips(self):
        imap = self.server(LOGIN + SELECT)
        smtp = self.server(SMTP)
        await mailbox.verify(ACCOUNT)
        imap.connect.assert_called_once_with(("1.1.1.1", 993))
        smtp.connect.assert_called_once_with(("1.1.1.1", 465))
        self.assertEqual(
            self.wrap.call_args_list,
            [
                call(imap, server_hostname="imap.example.org"),
                call(smtp, server_hostname="smtp.example.org"),
            ],
        )
        self.assertIn(b'ID ("name" "NexaFlow")', self.sent(imap))
        self.assertIn(b'EXAMINE "INBOX"', self.sent(imap))
        self.assertNotIn(b"mail FROM", self.sent(smtp))
        self.assertIn(b"AUTH PLAIN", self.sent(smtp))
        self.assertTrue(imap.close.called and smtp.close.called)

    async def test_starttls_required_before_auth(self):
        settings = dict(ACCOUNT, smtp_port=587)
        refused = self.server(b"220 hello\r\n250 AUTH PLAIN\r\n")
        with self.assertRaises(IntegrationProviderError):
            await mailbox.execute(settings, "send_email", OUTGOING)
        self.assertNotIn(b"AUTH", self.sent(refused))
        smtp = self.server(
            b"220 ready\r\n250-fake\r\n250 STARTTLS\r\n220 go\r\n",
            SMTP.split(b"\r\n", 1)[1] + RECIPIENT + b"250 queued\r\n",
        )
        await mailbox.execute(settings, "send_email", OUTGOING)
        data = self.sent(smtp)
        self.assertLess(data.index(b"STARTTLS"), data.index(b"AUTH PLAIN"))
        self.wrap.assert_called_once_with(smtp, server_hostname=settings["smtp_host"])

    async def test_invalid_hosts_mix_of_private_public_and_ports_rejected(self):
        for host in ("*.example.org", "127.0.0.1", "localhost", "host:123"):
            with self.assertRaises(IntegrationProviderError) as caught:
                await mailbox.verify(dict(ACCOUNT, imap_host=host))
            self.assertEqual(caught.exception.reason, "server_denied")
        with self.assertRaises(IntegrationProviderError):
            await mailbox.execute(dict(ACCOUNT, smtp_port=25), "send_email", OUTGOING)
        self.sockets.getaddrinfo.side_effect = None
        for ip in ("10.0.0.1", "169.254.169.254", "::ffff:127.0.0.1", "fe80::1"):
            self.sockets.getaddrinfo.return_value = [
                (0, 0, 0, "", ("1.1.1.1", 465)),
                (0, 0, 0, "", (ip, 465)),
            ]
            with self.assertRaises(IntegrationProviderError) as caught:
                await mailbox.execute(ACCOUNT, "send_email", OUTGOING)
            self.assertEqual(caught.exception.reason, "server_denied")
        self.sockets.socket.assert_not_called()

    async def test_authentication_rejection_is_sanitized(self):
        async def check(operation, reason):
            with self.assertRaises(IntegrationProviderError) as caught:
                await operation
            self.assertEqual(caught.exception.reason, reason)
            self.assertTrue(caught.exception.unauthorized)
            self.assertFalse(caught.exception.uncertain)
            self.assertNotIn(ACCOUNT["password"], str(caught.exception))

        self.server(
            LOGIN.split(b"A1")[0] + b"A1 NO [AUTHENTICATIONFAILED] private-code\r\n"
        )
        await check(mailbox.verify(ACCOUNT), "imap_authentication")
        rejected = SMTP.split(b"235")[0] + b"535 private-code\r\n"
        self.server(LOGIN + SELECT)
        self.server(rejected)
        await check(mailbox.verify(ACCOUNT), "smtp_authentication")
        self.server(rejected)
        await check(
            mailbox.execute(ACCOUNT, "send_email", OUTGOING), "smtp_authentication"
        )

    async def test_verification_reports_only_known_transport_failures(self):
        async def check(reason):
            with self.assertRaises(IntegrationProviderError) as caught:
                await mailbox.verify(ACCOUNT)
            self.assertEqual(caught.exception.reason, reason)
            self.assertFalse(caught.exception.unauthorized)
            self.assertNotIn(ACCOUNT["password"], str(caught.exception))

        self.server().connect.side_effect = ConnectionRefusedError("private-code")
        await check("connection")
        self.server().connect.side_effect = TimeoutError("private-code")
        await check("timeout")
        self.server()
        self.wrap.side_effect = ssl.SSLCertVerificationError("private-code")
        await check("tls_verification")
        self.sockets.getaddrinfo.side_effect = socket.gaierror("private-code")
        await check("connection")

    async def test_connection_setup_does_not_send_login_on_failure(self):
        unreachable = self.server()
        unreachable.connect.side_effect = ConnectionRefusedError
        untrusted = self.server()
        self.wrap.side_effect = ssl.SSLCertVerificationError
        for sock in (unreachable, untrusted):
            with self.assertRaises(IntegrationProviderError) as caught:
                await mailbox.execute(ACCOUNT, "send_email", OUTGOING)
            sock.sendall.assert_not_called()
            self.assertFalse(caught.exception.uncertain)
        self.wrap.assert_called_once()

    async def test_authentication_disconnect_and_temporary_denial(self):
        partial = LOGIN.split(b"A1")[0]
        for script in (partial, partial + b"A1 NO [UNAVAILABLE] later\r\n"):
            self.server(script)
            with self.assertRaises(IntegrationProviderError) as caught:
                await mailbox.verify(ACCOUNT)
            self.assertFalse(caught.exception.unauthorized)
        self.server(LOGIN + SELECT)
        self.server(SMTP.split(b"235")[0] + b"454 try later\r\n")
        with self.assertRaises(IntegrationProviderError) as caught:
            await mailbox.verify(ACCOUNT)
        self.assertEqual(caught.exception.reason, "smtp_authentication")
        self.assertFalse(caught.exception.unauthorized)

    async def test_search_pages_read_only_utf8_and_headers_only(self):
        sock = self.server(
            LOGIN
            + SELECT
            + b"+ continue\r\n* SEARCH 2 42 76\r\nA4 OK ids\r\n"
            + fetch(HEADER, 5)
        )
        result = await mailbox.execute(
            ACCOUNT,
            "search_emails",
            {
                "since": "2026-10-01",
                "before": "2026-10-03",
                "subject": '开"会',
                "sender": "friend",
                "unread_only": True,
                "limit": 1,
                "offset": 1,
            },
        )
        self.assertEqual(result["total"], 3)
        self.assertEqual(result["messages"][0]["message_id"], "56:42")
        self.assertTrue(result["messages"][0]["unread"])
        self.assertEqual(result["messages"][0]["reply_to"], OUTGOING["to"])
        data = self.sent(sock)
        self.assertIn(
            b"UID SEARCH CHARSET UTF-8 UNSEEN SINCE 01-Oct-2026 BEFORE 03-Oct-2026",
            data,
        )
        self.assertIn('FROM "friend" SUBJECT {7}\r\n开"会\r\n'.encode(), data)
        self.assertIn(b"UID FETCH 42 (UID FLAGS BODY.PEEK[HEADER.FIELDS", data)
        self.server(LOGIN + SELECT + b"* SEARCH\r\nA4 OK empty\r\n")
        self.assertEqual(
            (await mailbox.execute(ACCOUNT, "list_emails", {}))["messages"], []
        )

    async def test_two_non_ascii_filters_intersect_uids(self):
        sock = self.server(
            LOGIN
            + SELECT
            + b"+ go\r\n* SEARCH 2 42\r\nA4 OK sender\r\n"
            + b"+ go\r\n* SEARCH 42 77\r\nA5 OK subject\r\n"
            + fetch(HEADER, 6)
        )
        result = await mailbox.execute(
            ACCOUNT, "search_emails", {"sender": "张三", "subject": "会议"}
        )
        self.assertEqual(result["total"], 1)
        self.assertIn(b"UID FETCH 42 (", self.sent(sock))

    async def test_read_and_download_one_attachment_without_marking_seen(self):
        message = EmailMessage(policy=policy.SMTP)
        message.set_content("正文")
        message.add_attachment(
            b"binary",
            maintype="application",
            subtype="octet-stream",
            filename="../../财报.xls",
        )
        script = LOGIN + SELECT + fetch(message.as_bytes())
        sock = self.server(script)
        args = {"message_id": "56:42"}
        mail = await mailbox.execute(ACCOUNT, "read_email", args)
        self.assertIn(b"BODY.PEEK[]", self.sent(sock))
        self.assertEqual(mail["body"], "正文")
        att = mail["attachments"][0]
        self.assertEqual(att["filename"], "财报.xls")
        self.assertNotIn("content", att)
        self.server(script)
        result = await mailbox.execute(
            ACCOUNT,
            "download_attachment",
            dict(args, attachment_id=att["attachment_id"]),
        )
        self.assertEqual(
            result,
            {
                "content": b"binary",
                "filename": "财报.xls",
                "content_type": "application/octet-stream",
            },
        )
        self.server(script)
        with self.assertRaises(IntegrationProviderError):
            await mailbox.execute(
                ACCOUNT, "download_attachment", dict(args, attachment_id="99")
            )

    async def test_attachment_keeps_extension_with_long_filename(self):
        message = EmailMessage(policy=policy.SMTP)
        message.set_content("Invoice")
        message.add_attachment(
            b"binary",
            maintype="application",
            subtype="pdf",
            filename="报销明细" * 50 + ".pdf",
        )
        self.server(LOGIN + SELECT + fetch(message.as_bytes()))
        mail = await mailbox.execute(ACCOUNT, "read_email", {"message_id": "56:42"})
        filename = mail["attachments"][0]["filename"]
        self.assertTrue(filename.endswith(".pdf"))
        self.assertLessEqual(len(filename), 120)
        self.assertLessEqual(len(filename.encode()), 255)

    async def test_save_draft_and_list_unicode_folder(self):
        name = mailbox._folder("草稿 & 下载")
        self.assertEqual(name, '"&g0l6Pw- &- &TguPfQ-"')
        folders = (
            LOGIN
            + b'* LIST (\\Noselect) "/" "ignored"\r\n* LIST (\\Drafts) "/" '
            + name.encode()
            + b"\r\nA3 OK list\r\n"
        )
        self.server(folders)
        result = await mailbox.execute(ACCOUNT, "list_folders", {})
        self.assertEqual(result["folders"], [{"name": "草稿 & 下载", "drafts": True}])
        sock = self.server(folders + b"+ continue\r\nA4 OK stored\r\n")
        self.assertTrue(
            (await mailbox.execute(ACCOUNT, "create_draft", OUTGOING))["created"]
        )
        self.assertIn(b"APPEND " + name.encode() + b" (\\Draft)", self.sent(sock))

    async def test_unknown_draft_folder_and_expunge_race_fail_closed(self):
        sock = self.server(LOGIN + b"* LIST () NIL INBOX\r\nA3 OK list\r\n")
        with self.assertRaisesRegex(IntegrationProviderError, "drafts folder"):
            await mailbox.execute(ACCOUNT, "create_draft", OUTGOING)
        self.assertNotIn(b"APPEND", self.sent(sock))
        self.server(LOGIN + SELECT + b"* 1 EXPUNGE\r\nA4 OK done\r\n")
        with self.assertRaisesRegex(IntegrationProviderError, "not found"):
            await mailbox.execute(ACCOUNT, "read_email", {"message_id": "56:42"})
        self.server(LOGIN + b"A3 NO denied\r\n")
        with self.assertRaisesRegex(IntegrationProviderError, "rejected"):
            await mailbox.execute(ACCOUNT, "list_emails", {})

    async def test_reply_checks_the_actual_recipient_and_threads_message(self):
        self.server(LOGIN + SELECT + fetch(HEADER))
        args: dict = {"message_id": "56:42", "body": "hello", "to": "other@example.org"}
        with self.assertRaises(IntegrationProviderError):
            await mailbox.execute(ACCOUNT, "reply_email", args)
        self.server(LOGIN + SELECT + fetch(HEADER))
        sock = self.server(SMTP + RECIPIENT + b"250 done\r\n")
        args["to"] = OUTGOING["to"]
        args["attachments"] = [
            {"filename": "reply.txt", "content": b"hello", "content_type": "text/plain"}
        ]
        await mailbox.execute(ACCOUNT, "reply_email", args)
        data = self.sent(sock)
        self.assertIn(b"Subject: Re: Hello", data)
        self.assertIn(b"In-Reply-To: <mail@example.org>", data)
        self.assertIn(b"References: <mail@example.org>", data)
        self.assertIn(b'filename="reply.txt"', data)

    async def test_move_and_seen_do_not_expunge_unrelated_messages(self):
        search = LOGIN + SELECT + b"* SEARCH 42\r\nA4 OK found\r\n"
        for operation, expected in (
            ("move_email", b'UID MOVE 42 "Work"'),
            ("mark_as_read", rb"UID STORE 42 +FLAGS.SILENT (\Seen)"),
        ):
            sock = self.server(search + b"A5 OK done\r\n")
            await mailbox.execute(
                ACCOUNT, operation, {"message_id": "56:42", "destination": "Work"}
            )
            self.assertIn(expected, self.sent(sock))
            self.assertNotIn(b"EXPUNGE", self.sent(sock))
        for script in (
            search.replace(b" MOVE", b""),
            search.replace(b"SEARCH 42", b"SEARCH"),
        ):
            sock = self.server(script)
            with self.assertRaises(IntegrationProviderError):
                await mailbox.execute(
                    ACCOUNT,
                    "move_email",
                    {"message_id": "56:42", "destination": "Work"},
                )
            self.assertNotIn(b"UID MOVE", self.sent(sock))

    async def test_uncertain_only_after_dispatch_not_explicit_rejection(self):
        for script, unknown in (
            (SMTP, False),
            (SMTP + RECIPIENT, True),
            (SMTP + RECIPIENT + b"550 rejected\r\n250 reset\r\n", False),
        ):
            self.server(script)
            with self.assertRaises(IntegrationProviderError) as caught:
                await mailbox.execute(ACCOUNT, "send_email", OUTGOING)
            self.assertEqual(caught.exception.uncertain, unknown)
        self.server(LOGIN + SELECT + b"* SEARCH 42\r\nA4 OK found\r\n")
        with self.assertRaises(IntegrationProviderError) as caught:
            await mailbox.execute(ACCOUNT, "mark_as_read", {"message_id": "56:42"})
        self.assertTrue(caught.exception.uncertain)

    async def test_bounds_injection_and_stale_uid(self):
        for field, value in (
            ("to", "me@example.org,foo@example.org"),
            ("subject", "hello\r\nBcc: foo@example.org"),
        ):
            with self.assertRaises(IntegrationProviderError):
                await mailbox.execute(ACCOUNT, "send_email", {**OUTGOING, field: value})
        for operation, args in (
            ("list_emails", {"folder": "x\r\nINVALID"}),
            ("list_emails", {"subject": "x\r\nINVALID"}),
            ("read_email", {"message_id": "57:42"}),
            ("read_email", {"message_id": "56:1:*"}),
            ("read_email", {"message_id": "56:42"}),
        ):
            sock = self.server(LOGIN + SELECT + b"* 1 FETCH (BODY[] {99999999999}\r\n")
            with self.assertRaises(IntegrationProviderError):
                await mailbox.execute(ACCOUNT, operation, args)
            self.assertNotIn(b"INVALID", self.sent(sock))
        raw = b"Content-Type: text/html\r\n\r\n<p>Hello</p><script>hidden</script><p>again</p>"
        self.assertEqual(mime.content(mime.parse(raw))["body"], "Hello\nagain")
        self.assertTrue(mime.content(mime.parse(b"\r\n" + b"x" * 33000))["truncated"])

    def test_mime_limits_and_fallbacks(self):
        raw = b"Content-Type: text/plain; charset=invalid\r\n\r\nunknown"
        self.assertEqual(mime.content(mime.parse(raw))["body"], "unknown")
        message = mime.parse(
            b"Content-Type: application/unknown\r\nContent-Disposition: attachment\r\n\r\nabc"
        )
        self.assertEqual(mime.content(message)["body"], "")
        with patch.object(mime, "_MAX_FILE", 2):
            with self.assertRaisesRegex(IntegrationProviderError, "size limit"):
                mime.content(message, "1")
            with self.assertRaisesRegex(IntegrationProviderError, "size limit"):
                mime.compose(ACCOUNT, dict(OUTGOING, attachments=[{"content": b"abc"}]))
        many_parts = b"Content-Type: multipart/mixed; boundary=X\r\n\r\n" + (
            b"--X\r\n\r\npart\r\n" * 129 + b"--X--\r\n"
        )
        with self.assertRaisesRegex(IntegrationProviderError, "too many parts"):
            mime.parse(many_parts)

    async def test_timeout_cancels_before_delayed_write(self):
        release = threading.Event()
        finished = threading.Event()
        called = []

        def slow(session):
            try:
                release.wait(1)
                session.check()
                called.append("late")
            finally:
                finished.set()

        with patch.object(connection, "_TIMEOUT", 0.02):
            with self.assertRaises(IntegrationProviderError) as caught:
                await connection.run(slow)
        self.assertEqual(caught.exception.reason, "timeout")
        release.set()
        self.assertTrue(await asyncio.to_thread(finished.wait, 1))
        self.assertEqual(called, [])


if __name__ == "__main__":
    unittest.main()
