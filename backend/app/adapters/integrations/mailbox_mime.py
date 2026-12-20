"""Convert MIME to bounded, inert text and explicitly requested binary files."""

import re
from email import policy
from email.headerregistry import Address
from email.message import EmailMessage
from email.parser import BytesParser
from email.utils import formatdate, make_msgid
from html.parser import HTMLParser

from app.ports.integrations import IntegrationProviderError

_MAX_FILE = 5 * 1024 * 1024
_MAX_TEXT = 32 * 1024


def _text(value, limit=500):
    raw = str(value).encode("utf-8", "replace").decode()
    return re.sub(r"[\x00-\x1f\x7f]", " ", raw[:limit]).strip()


def _address(value):
    if (
        not value.isascii()
        or len(value) > 254
        or not re.fullmatch(
            r"[^\s@<>()\[\],;:\\\"\x00-\x1f\x7f]+@[a-zA-Z0-9.-]+", value
        )
        or Address(addr_spec=value).addr_spec != value
    ):
        raise IntegrationProviderError("Invalid mailbox address.")
    return value


def _reply_address(message):
    header = message.get("Reply-To", message.get("From"))
    if header and not header.defects and len(header.addresses) == 1:
        address = header.addresses[0].addr_spec
        if len(address) <= 254 and address.isprintable():
            return address
    return ""


def parse(raw: bytes) -> EmailMessage:
    parts = 0

    def part(**kwargs):
        nonlocal parts
        parts += 1
        if parts > 128:
            raise IntegrationProviderError("Mailbox message has too many parts.")
        return EmailMessage(**kwargs)

    return BytesParser(_class=part, policy=policy.default).parsebytes(raw)


def headers(message):
    return {
        "subject": _text(message.get("Subject", "")),
        "sender": _text(message.get("From", "")),
        "reply_to": _reply_address(message),
        "to": _text(message.get("To", "")),
        "date": _text(message.get("Date", "")),
    }


class _HtmlText(HTMLParser):
    def __init__(self):
        super().__init__()
        self.hidden = False
        self.pieces = []
        self.remaining = _MAX_TEXT + 1

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style"):
            self.hidden = True

    def handle_endtag(self, tag):
        if tag in ("script", "style"):
            self.hidden = False

    def handle_data(self, data):
        if not self.hidden and self.remaining > 0 and data.strip():
            self.pieces.append(data.strip()[: self.remaining])
            self.remaining -= len(self.pieces[-1]) + 1


def _body(message):
    part = message.get_body(preferencelist=("plain", "html"))
    if part is None:
        return "", False
    try:
        text = part.get_content()
    except LookupError:
        text = part.get_payload(decode=True).decode("utf-8", "replace")
    text = text.replace("\x00", "").strip()
    if part.get_content_type() == "text/html":
        parser = _HtmlText()
        parser.feed(text[: 4 * _MAX_TEXT])
        parser.close()
        display = "\n".join(parser.pieces)
        truncated = len(display) > _MAX_TEXT or len(text) > 4 * _MAX_TEXT
        return display[:_MAX_TEXT], truncated
    return text[:_MAX_TEXT], len(text) > _MAX_TEXT


def _filename(name):
    # Keep the extension when fitting the artifact and filesystem name limits.
    leaf = re.split(r"[/\\]", name)[-1].strip(". ")
    base, _, ext = leaf.rpartition(".")
    suffix = (
        "." + ext
        if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9+_-]{0,31}", ext) and base
        else ""
    )
    stem = _text(base if suffix else leaf, 120 - len(suffix))
    stem = stem.encode()[: 255 - len(suffix)].decode("utf-8", "ignore").strip(". ")
    return (stem or "attachment") + suffix


def content(message, attachment_id=None):
    attachments = []
    for part in message.walk():
        if part.is_multipart() or not (part.is_attachment() or part.get_filename()):
            continue
        name = _filename(part.get_filename() or "attachment")
        mime = part.get_content_type()
        if len(mime) > 127 or not re.fullmatch(r"[a-z0-9.+_-]+/[a-z0-9.+_-]+", mime):
            mime = "application/octet-stream"
        data = part.get_payload(decode=True) or b""
        key = str(len(attachments) + 1)
        if key == attachment_id:
            if len(data) > _MAX_FILE:
                raise IntegrationProviderError(
                    "Mailbox attachment exceeds the size limit."
                )
            return {"filename": name, "content_type": mime, "content": data}
        attachments.append(
            {
                "attachment_id": key,
                "filename": name,
                "content_type": mime,
                "size": len(data),
            }
        )
    if attachment_id is not None:
        raise IntegrationProviderError("Mailbox attachment not found.")
    body, truncated = _body(message)
    return {"body": body, "truncated": truncated, "attachments": attachments}


def compose(account, arguments, original=None):
    sender = _address(account["email"])
    recipient = _address(arguments["to"])
    message = EmailMessage(policy=policy.SMTP)
    message["From"] = sender
    message["To"] = recipient
    message["Date"] = formatdate(usegmt=True)
    message["Message-ID"] = make_msgid(domain=sender.split("@")[1])
    if original is not None:
        if recipient != _reply_address(original):
            raise IntegrationProviderError(
                "Reply recipient does not match the message."
            )
        subject = _text(original.get("Subject", ""))
        if not subject.lower().startswith("re:"):
            subject = f"Re: {subject}"
        reference = str(original.get("Message-ID", ""))
        if re.fullmatch(r"<[^\s<>]{1,500}>", reference) and reference.isascii():
            message["In-Reply-To"] = reference
            message["References"] = reference
    else:
        subject = arguments["subject"]
        if re.search(r"[\x00-\x1f\x7f]", subject):
            raise IntegrationProviderError("Invalid mailbox subject.")
    message["Subject"] = subject
    message.set_content(arguments["body"], cte="base64")
    total = 0
    for file in arguments.get("attachments", []):
        total += len(file["content"])
        if total > _MAX_FILE:
            raise IntegrationProviderError("Mailbox attachments exceed the size limit.")
        mime = file["content_type"]
        if not re.fullmatch(r"[\w.+-]+/[\w.+-]+", mime, re.ASCII):
            mime = "application/octet-stream"
        main, subtype = mime.split("/")
        message.add_attachment(
            file["content"],
            maintype=main,
            subtype=subtype,
            # The artifact name is validated and approved verbatim by its owner.
            filename=file["filename"],
        )
    return message.as_bytes()
