"""Weixin iLink Bot API. Only credentials from the authenticated QR flow select a bot."""

import asyncio
import base64
import hashlib
import json
import re
import secrets
from urllib.parse import urlencode

import httpx
from cryptography.hazmat.primitives import padding
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

from app.infra.http_clients import shared_async_http_resource
from app.ports.weixin import API_HOST, CDN_HOST, ChannelError, LoginExpired

_VERSION = "3.0.0/NexaFlow"
_CDN = f"https://{CDN_HOST}/c2c"
_APP = {"iLink-App-Id": "bot", "iLink-App-ClientVersion": str(3 << 16)}


class _PollTimeout(ChannelError):
    """No answer before the long-poll deadline."""


def _host(value: object) -> str:
    # No ports, paths, credentials, or arbitrary server-provided destinations.
    if not isinstance(value, str) or not re.fullmatch(
        r"ilinkai[a-z0-9-]*\.(?:weixin\.qq\.com|wechat\.com)", value
    ):
        raise ChannelError
    return value


def _field(data, key, limit=4096):
    value = data.get(key)
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise ChannelError
    return value


async def _request(
    method, url, *, headers=None, body=None, limit=1024 * 1024, timeout=20
):
    # A transport has no redirects, cookies or HTTP client INFO logs of QR/PIN URLs.
    transport = shared_async_http_resource(
        "weixin", lambda: httpx.AsyncHTTPTransport(trust_env=False)
    )
    try:
        request = httpx.Request(method, url, headers=headers, content=body)
        async with asyncio.timeout(timeout):
            response = await transport.handle_async_request(request)
            try:
                if response.status_code != 200:
                    raise ChannelError
                result = bytearray()
                async for part in response.aiter_raw():
                    if len(result) + len(part) > limit:
                        raise ChannelError
                    result.extend(part)
                return bytes(result), response.headers
            finally:
                await response.aclose()
    except (TimeoutError, httpx.ReadTimeout):
        raise _PollTimeout from None
    except (httpx.HTTPError, ValueError, OSError):
        raise ChannelError from None


async def _api(host, method, data=None, *, token=None, timeout=20):
    headers = dict(_APP)
    body = None
    if data is not None:
        headers.update(
            {
                "Content-Type": "application/json",
                "AuthorizationType": "ilink_bot_token",
                "X-WECHAT-UIN": base64.b64encode(
                    str(secrets.randbits(32)).encode()
                ).decode(),
            }
        )
        if token:
            headers["Authorization"] = f"Bearer {token}"
            data = {
                **data,
                "base_info": {"channel_version": _VERSION, "bot_agent": "NexaFlow/1.0"},
            }
        body = json.dumps(data, ensure_ascii=False).encode()
    raw, _ = await _request(
        "POST" if body else "GET",
        f"https://{_host(host)}/ilink/bot/{method}",
        headers=headers,
        body=body,
        timeout=timeout,
    )
    try:
        result = json.loads(raw)
    except (ValueError, RecursionError):
        raise ChannelError from None
    if not isinstance(result, dict):
        raise ChannelError
    for code in (result.get("ret"), result.get("errcode")):
        if code == -14:
            raise LoginExpired
        if code:
            raise ChannelError
    return result


def _cdn_url(data, *, filekey=None):
    upload = filekey is not None
    full = data.get("upload_full_url" if upload else "full_url")
    if isinstance(full, str) and full.startswith(f"https://{CDN_HOST}/"):
        return full
    if upload:
        params = {
            "encrypted_query_param": _field(data, "upload_param"),
            "filekey": filekey,
        }
        return f"{_CDN}/upload?{urlencode(params)}"
    params = {"encrypted_query_param": _field(data, "encrypt_query_param")}
    return f"{_CDN}/download?{urlencode(params)}"


def _decode(raw, item, media, image):
    # Wire encoding specified by Tencent's iLink CDN protocol.
    try:
        if image and item.get("aeskey"):
            key = bytes.fromhex(_field(item, "aeskey", 32))
        elif image and not media.get("aes_key"):
            return raw
        else:
            key = base64.b64decode(_field(media, "aes_key", 64), validate=True)
            if len(key) == 32:
                key = bytes.fromhex(key.decode("ascii"))
        if len(key) != 16:
            raise ChannelError
        decryptor = Cipher(algorithms.AES128(key), modes.ECB()).decryptor()
        unpadder = padding.PKCS7(128).unpadder()
        return (
            unpadder.update(decryptor.update(raw) + decryptor.finalize())
            + unpadder.finalize()
        )
    except ValueError:
        raise ChannelError from None


def _encode(content, key):
    padder = padding.PKCS7(128).padder()
    encryptor = Cipher(algorithms.AES128(key), modes.ECB()).encryptor()
    return (
        encryptor.update(padder.update(content) + padder.finalize())
        + encryptor.finalize()
    )


class ILinkClient:
    async def qr(self):
        data = await _api(
            API_HOST,
            "get_bot_qrcode?bot_type=3",
            {
                "local_token_list": [],
                "bot_spam_business_data": base64.b64encode(
                    b'{"verify_pin":1}'
                ).decode(),
            },
        )
        return _field(data, "qrcode"), _field(data, "qrcode_img_content", 2048)

    async def login(self, host, qr, pin):
        query = urlencode({"qrcode": qr, **({"verify_code": pin} if pin else {})})
        try:
            data = await _api(host, f"get_qrcode_status?{query}", timeout=35)
        except _PollTimeout:
            return {"status": "wait"}
        status = _field(data, "status", 64)
        if "need_verifycode" in status:
            return {"status": "pin"}
        if status == "scaned_but_redirect":
            return {"status": "scanned", "host": _host(data.get("redirect_host"))}
        if status in ("wait", "scaned"):
            return {"status": "wait" if status == "wait" else "scanned"}
        if status in ("expired", "verify_code_blocked", "binded_redirect"):
            raise LoginExpired
        if status != "confirmed":
            raise ChannelError
        base = data.get("baseurl") or f"https://{host}"
        if not isinstance(base, str) or not base.startswith("https://"):
            raise ChannelError
        return {
            "status": "connected",
            "host": _host(base.removeprefix("https://").rstrip("/")),
            "token": _field(data, "bot_token"),
            "bot": _field(data, "ilink_bot_id", 256),
            "owner": _field(data, "ilink_user_id", 256),
        }

    async def updates(self, account):
        try:
            return await _api(
                account["host"],
                "getupdates",
                {"get_updates_buf": account.get("cursor", "")},
                token=account["token"],
                timeout=45,
            )
        except _PollTimeout:
            return {"msgs": []}

    async def download(self, item, limit):
        image = item["type"] == 2
        value = item.get("image_item" if image else "file_item")
        if not isinstance(value, dict) or not isinstance(value.get("media"), dict):
            raise ChannelError
        media = value["media"]
        raw, _ = await _request("GET", _cdn_url(media), limit=limit + 16)
        content = await asyncio.to_thread(_decode, raw, value, media, image)
        if not content or len(content) > limit:
            raise ChannelError
        if image:
            suffix = "png" if content.startswith(b"\x89PNG") else "jpg"
            if content.startswith(b"GIF8"):
                suffix = "gif"
            elif content[8:12] == b"WEBP":
                suffix = "webp"
            return f"wechat-{secrets.token_hex(5)}.{suffix}", content
        name = _field(value, "file_name", 255)
        if "/" in name or "\\" in name or any(ord(char) < 32 for char in name):
            raise ChannelError
        return name, content

    async def _send(self, account, context, item):
        await _api(
            account["host"],
            "sendmessage",
            {
                "msg": {
                    "from_user_id": "",
                    "to_user_id": account["owner"],
                    "client_id": secrets.token_hex(16),
                    "message_type": 2,
                    "message_state": 2,
                    "context_token": context,
                    "item_list": [item],
                }
            },
            token=account["token"],
        )

    async def send_text(self, account, context, text):
        await self._send(account, context, {"type": 1, "text_item": {"text": text}})

    async def send_file(self, account, context, filename, content):
        image = content.startswith((b"\x89PNG\r\n\x1a\n", b"\xff\xd8\xff"))
        key = secrets.token_bytes(16)
        filekey = secrets.token_hex(16)
        encrypted = await asyncio.to_thread(_encode, content, key)
        upload = await _api(
            account["host"],
            "getuploadurl",
            {
                "filekey": filekey,
                "media_type": 1 if image else 3,
                "to_user_id": account["owner"],
                "rawsize": len(content),
                "rawfilemd5": hashlib.md5(content, usedforsecurity=False).hexdigest(),
                "filesize": len(encrypted),
                "no_need_thumb": True,
                "aeskey": key.hex(),
            },
            token=account["token"],
        )
        _, headers = await _request(
            "POST",
            _cdn_url(upload, filekey=filekey),
            headers={"Content-Type": "application/octet-stream"},
            body=encrypted,
        )
        media = {
            "encrypt_query_param": _field(headers, "x-encrypted-param"),
            "aes_key": base64.b64encode(key.hex().encode()).decode(),
            "encrypt_type": 1,
        }
        if image:
            item = {
                "type": 2,
                "image_item": {"media": media, "mid_size": len(encrypted)},
            }
        else:
            item = {
                "type": 4,
                "file_item": {
                    "file_name": filename,
                    "len": str(len(content)),
                    "media": media,
                },
            }
        await self._send(account, context, item)
