"""Personal IMAP/SMTP operations. Use mailbox-relative UIDs, never sequence numbers."""

import base64
import re
import smtplib
from datetime import date
from itertools import islice

from app.adapters.integrations import mailbox_mime as mime
from app.adapters.integrations.mailbox_connection import imap, quoted, run, smtp
from app.ports.integrations import IntegrationProviderError

_HEADER = "BODY.PEEK[HEADER.FIELDS (FROM TO SUBJECT DATE MESSAGE-ID REPLY-TO)]"
_MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split()


async def verify(account: dict) -> None:
    await run(_verify, account)


async def execute(account: dict, operation: str, arguments: dict) -> dict:
    return await run(_execute, account, operation, arguments)


def _verify(session, account):
    # Some providers authenticate even when the account cannot open its inbox.
    with imap(session, account) as client:
        _select(client, "INBOX", readonly=True)
    with smtp(session, account):
        pass


def _ok(result):
    status, data = result
    if status != "OK":
        raise IntegrationProviderError("Mailbox request rejected.")
    return data


def _folder(name):
    """IMAP4rev1 uses modified UTF-7 and quoted mailbox names (RFC 3501)."""

    def encode(match):
        if match[0] == "&":
            return "&-"
        b64 = base64.b64encode(match[0].encode("utf-16-be"), altchars=b"+,")
        return "&" + b64.decode().rstrip("=") + "-"

    quoted(name)
    return quoted(re.sub(r"&|[^ -~]+", encode, name))


def _decode_folder(value):
    def decode(match):
        if not match[1]:
            return "&"
        raw = match[1] + "=" * (-len(match[1]) % 4)
        return base64.b64decode(raw, altchars=b"+,", validate=True).decode("utf-16-be")

    return re.sub(r"&([A-Za-z0-9+,]*)-", decode, value.decode("ascii"))


def _folders(client):
    folders = []
    for row in _ok(client.list()):
        header, literal = row if isinstance(row, tuple) else (row, None)
        if not header:
            continue
        match = re.fullmatch(rb'\(([^)]*)\) (?:NIL|"[^"]*") (.+)', header)
        if not match:
            continue
        flags = match[1].lower().split()
        if b"\\noselect" in flags:
            continue
        value = literal or match[2]
        if literal is None and value.startswith(b'"') and value.endswith(b'"'):
            value = re.sub(rb'\\(["\\])', rb"\1", value[1:-1])
        name = _decode_folder(value)
        if 0 < len(name) <= 255 and name.isprintable():
            folders.append({"name": name, "drafts": b"\\drafts" in flags})
    return folders


def _draft_folder(client):
    folders = _folders(client)
    for row in folders:
        if row["drafts"] or row["name"].lower() in ("drafts", "草稿箱", "草稿"):
            return row["name"]
    raise IntegrationProviderError("Specify the drafts folder.")


def _number(raw):
    if not re.fullmatch(rb"[1-9][0-9]{0,9}", raw) or int(raw) > 4294967295:
        raise ValueError
    return raw.decode()


def _select(client, folder, *, readonly):
    _ok(client.select(_folder(folder), readonly=readonly))
    _, data = client.response("UIDVALIDITY")
    return _number(data[0])


def _uid(message_id, validity):
    version, _, uid = message_id.partition(":")
    if version != validity:
        raise IntegrationProviderError("Mailbox changed. List messages again.")
    return _number(uid.encode("ascii"))


def _search(client, args):
    terms = []
    literals = []
    if args.get("unread_only"):
        terms.append("UNSEEN")
    for key in ("since", "before"):
        if key in args:
            day = date.fromisoformat(args[key])
            terms.extend(
                [key.upper(), f"{day.day:02}-{_MONTHS[day.month - 1]}-{day.year:04}"]
            )
    for key, field in (("sender", "FROM"), ("subject", "SUBJECT")):
        if args.get(key):
            value = args[key]
            if value.isascii():
                terms.extend([field, quoted(value)])
            else:
                literals.append((field, value.encode()))
    if not literals:
        data = _ok(client.uid("SEARCH", *(terms or ["ALL"])))
        return (data[0] or b"").split()

    # Non-ASCII search strings need IMAP literals. imaplib supports one per
    # command, so intersect the two UID sets when both filters need one.
    matches = None
    for field, value in literals:
        client.literal = value
        data = _ok(client.uid("SEARCH", "CHARSET", "UTF-8", *terms, field))
        ids = (data[0] or b"").split()
        if matches is None:
            matches = ids
        else:
            allowed = set(ids)
            matches = [uid for uid in matches if uid in allowed]
    return matches or []


def _fetch(client, uids, *, full=False):
    # Request UID and FLAGS before BODY. Servers may nevertheless place them
    # after the literal, which imaplib returns as a separate trailer.
    fields = "BODY.PEEK[]" if full else _HEADER
    rows = _ok(client.uid("FETCH", ",".join(uids), f"(UID FLAGS {fields})"))
    messages = {}
    for index, row in enumerate(rows):
        if not isinstance(row, tuple):
            continue
        meta, raw = row
        if index + 1 < len(rows) and isinstance(rows[index + 1], bytes):
            meta += rows[index + 1]
        match = re.search(rb"\bUID ([0-9]+)\b", meta, re.I)
        if not match:
            continue
        uid = _number(match[1])
        if uid in uids:
            flags = re.search(rb"FLAGS \(([^)]*)\)", meta, re.I)
            unread = flags is not None and b"\\seen" not in flags[1].lower().split()
            messages[uid] = mime.parse(raw), unread
    return messages


def _list(client, args, validity):
    limit = args.get("limit", 20)
    offset = args.get("offset", 0)
    if not 1 <= limit <= 50 or not 0 <= offset <= 10000:
        raise ValueError
    ids = _search(client, args)
    page = [_number(uid) for uid in islice(reversed(ids), offset, offset + limit)]
    messages = _fetch(client, page) if page else {}
    return {
        "folder": args.get("folder", "INBOX"),
        "total": len(ids),
        "offset": offset,
        "messages": [
            {
                "message_id": f"{validity}:{uid}",
                "unread": messages[uid][1],
                **mime.headers(messages[uid][0]),
            }
            for uid in page
            if uid in messages
        ],
    }


def _send(session, account, args, original=None):
    data = mime.compose(account, args, original)
    with smtp(session, account) as client:
        try:
            client.sendmail(account["email"], [args["to"]], data)
        except smtplib.SMTPDataError as exc:
            if 400 <= exc.smtp_code <= 599:
                raise IntegrationProviderError(
                    "Mailbox server rejected the email."
                ) from None
            raise
    return {"sent": True, "to": args["to"]}


def _execute(session, account, operation, args):
    if operation == "send_email":
        return _send(session, account, args)
    with imap(session, account) as client:
        if operation == "list_folders":
            return {"folders": _folders(client)}
        if operation == "create_draft":
            folder = args.get("folder") or _draft_folder(client)
            name = _folder(folder)
            data = mime.compose(account, args)
            session.check()
            session.uncertain = True
            _ok(client.append(name, r"(\Draft)", None, data))
            return {"created": True, "folder": folder}

        modify = operation in ("move_email", "mark_as_read")
        folder = args.get("folder", "INBOX")
        validity = _select(client, folder, readonly=not modify)
        if operation in ("list_emails", "search_emails"):
            return _list(client, args, validity)
        uid = _uid(args["message_id"], validity)
        if modify:
            found = _ok(client.uid("SEARCH", "UID", uid))
            if uid.encode() not in (found[0] or b"").split():
                raise IntegrationProviderError("Mailbox message not found.")
            if operation == "move_email":
                if "MOVE" not in client.capabilities:
                    raise IntegrationProviderError(
                        "Mailbox server does not support MOVE."
                    )
                command = ("MOVE", uid, _folder(args["destination"]))
            else:
                command = ("STORE", uid, "+FLAGS.SILENT", r"(\Seen)")
            session.check()
            session.uncertain = True
            _ok(client.uid(*command))
            return {"updated": True}

        messages = _fetch(client, [uid], full=operation != "reply_email")
        if uid not in messages:
            raise IntegrationProviderError("Mailbox message not found.")
        message, unread = messages[uid]
        if operation == "read_email":
            return {
                "folder": folder,
                "message_id": args["message_id"],
                "unread": unread,
                **mime.headers(message),
                **mime.content(message),
            }
        if operation == "download_attachment":
            return mime.content(message, args["attachment_id"])
        if operation != "reply_email":
            raise IntegrationProviderError("Unsupported mailbox operation.")
    return _send(session, account, args, message)
