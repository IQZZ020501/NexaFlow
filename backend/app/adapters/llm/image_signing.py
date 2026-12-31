"""Authenticated text-to-image requests for two fixed service endpoints."""

import base64
import hashlib
import hmac
from datetime import UTC, datetime
from email.utils import formatdate

import httpx

from app.ports.llm import ImageOptions


def hunyuan_request(
    credentials: dict, prompt: str, options: ImageOptions, params: dict
) -> httpx.Request:
    # Tencent Cloud API 3.0. Sign the actual serialized bytes sent to the service.
    host = "hunyuan.tencentcloudapi.com"
    request = httpx.Request(
        "POST",
        f"https://{host}/",
        json={
            **params,
            "Prompt": prompt,
            "Resolution": options.size.replace("x", ":"),
            "RspImgType": "base64",
        },
    )
    now = datetime.now(UTC)
    date = now.date().isoformat()
    timestamp = str(int(now.timestamp()))
    canonical = (
        f"POST\n/\n\ncontent-type:application/json\nhost:{host}\n\ncontent-type;host\n"
        + hashlib.sha256(request.content).hexdigest()
    )
    scope = f"{date}/hunyuan/tc3_request"
    message = (
        f"TC3-HMAC-SHA256\n{timestamp}\n{scope}\n"
        + hashlib.sha256(canonical.encode()).hexdigest()
    )
    key = ("TC3" + credentials["secret_key"]).encode()
    for part in scope.split("/"):
        key = hmac.digest(key, part.encode(), "sha256")
    signature = hmac.digest(key, message.encode(), "sha256").hex()
    request.headers.update(
        {
            "X-TC-Action": "TextToImageLite",
            "X-TC-Version": "2023-09-01",
            "X-TC-Timestamp": timestamp,
            "Authorization": (
                f"TC3-HMAC-SHA256 Credential={credentials['secret_id']}/{scope}, "
                f"SignedHeaders=content-type;host, Signature={signature}"
            ),
        }
    )
    return request


def spark_request(
    credentials: dict, prompt: str, options: ImageOptions
) -> httpx.Request:
    host = "spark-api.cn-huabei-1.xf-yun.com"
    path = "/v2.1/tti"
    date = formatdate(usegmt=True)
    message = f"host: {host}\ndate: {date}\nPOST {path} HTTP/1.1"
    signature = hmac.digest(
        credentials["api_secret"].encode(), message.encode(), "sha256"
    )
    auth = (
        f'api_key="{credentials["api_key"]}", algorithm="hmac-sha256", '
        f'headers="host date request-line", signature="{base64.b64encode(signature).decode()}"'
    )
    width, height = map(int, options.size.split("x"))
    return httpx.Request(
        "POST",
        f"https://{host}{path}",
        params={
            "host": host,
            "date": date,
            "authorization": base64.b64encode(auth.encode()).decode(),
        },
        json={
            "header": {"app_id": credentials["app_id"]},
            "parameter": {
                "chat": {"domain": "general", "width": width, "height": height}
            },
            "payload": {"message": {"text": [{"role": "user", "content": prompt}]}},
        },
    )
