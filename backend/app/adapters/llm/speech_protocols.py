"""Wire formats for supported streaming ASR providers. Never expose signed URLs."""

import base64
import hmac
import json
import secrets
import time
import uuid
import zlib
from email.utils import formatdate
from urllib.parse import urlencode, urlsplit, urlunsplit

from app.ports.speech import SpeechRejected

QWEN = "aliyun_bai_lian_model_provider"
VOLC = "model_volcanic_engine_provider"
TENCENT = "model_tencent_cloud_provider"
XFYUN = "model_xf_provider"


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def _signed_url(provider: str, config: dict[str, str], model: str) -> str:
    key, secret = config["api_key"], config["api_secret"].encode()
    if provider == TENCENT:
        now = int(time.time())
        params = {
            "engine_model_type": model,
            "expired": now + 300,
            "needvad": 1,
            "nonce": secrets.randbelow(2**31 - 1) + 1,
            "secretid": key,
            "timestamp": now,
            "voice_format": 1,
            "voice_id": uuid.uuid4().hex,
        }
        app = config["app_id"]
        if not app.isascii() or not app.isdigit() or not model.startswith("16k_"):
            raise ValueError("Invalid realtime ASR configuration.")
        target = f"asr.cloud.tencent.com/asr/v2/{app}?" + urlencode(
            sorted(params.items())
        )
        signature = _b64(hmac.digest(secret, target.encode(), "sha1"))
        return "wss://" + target + "&" + urlencode({"signature": signature})

    host = "iat-api.xfyun.cn"
    date = formatdate(usegmt=True)
    source = f"host: {host}\ndate: {date}\nGET /v2/iat HTTP/1.1"
    signature = _b64(hmac.digest(secret, source.encode(), "sha256"))
    auth = (
        f'api_key="{key}", algorithm="hmac-sha256", '
        f'headers="host date request-line", signature="{signature}"'
    )
    query = urlencode(
        {"authorization": _b64(auth.encode()), "date": date, "host": host}
    )
    return f"wss://{host}/v2/iat?{query}"


def endpoint(
    provider: str, config: dict[str, str], model: str
) -> tuple[str, dict[str, str]]:
    if provider in (TENCENT, XFYUN):
        return _signed_url(provider, config, model), {}
    base = urlsplit(config["api_base"])
    scheme = {"https": "wss", "http": "ws"}[base.scheme]
    path = base.path.rstrip("/")
    key = config.get("api_key")
    headers = {"Authorization": f"Bearer {key}"} if key else {}
    if provider == VOLC:
        path = "/api/v3/sauc/bigmodel"
        query = ""
        headers = {
            "X-Api-Key": config["api_key"],
            "X-Api-Resource-Id": model,
            "X-Api-Connect-Id": str(uuid.uuid4()),
        }
    elif provider == QWEN:
        path = "/api-ws/v1/realtime"
        query = urlencode({"model": model})
        headers["OpenAI-Beta"] = "realtime=v1"
    else:
        path += "/realtime"
        query = "intent=transcription"
    return urlunsplit((scheme, base.netloc, path, query, "")), headers


def _volc_packet(kind: int, data: bytes) -> bytes:
    # Protocol v1, no sequence field or compression. Only the first payload is JSON.
    return (
        bytes((0x11, kind, 0x10 if kind == 0x10 else 0, 0))
        + len(data).to_bytes(4, "big")
        + data
    )


def speech_rejection(payload: dict, code: object = None) -> SpeechRejected:
    error = payload.get("error")
    source = error if isinstance(error, dict) else payload
    message = source.get("message") or source.get("err_msg") or error
    return SpeechRejected(
        code or source.get("code") or source.get("err_no"),
        message[:4096] if isinstance(message, str) else "",
    )


def _volc_result(data: bytes) -> tuple[str | None, bool]:
    if len(data) >= 8 and data[1] >> 4 == 15:
        raise SpeechRejected(int.from_bytes(data[4:8], "big"))
    if len(data) < 8 or data[1] >> 4 != 9:
        raise ValueError("Invalid recognition frame.")
    offset = (data[0] & 15) * 4 + (4 if data[1] & 1 else 0)
    body = data[offset + 4 :]
    if len(body) != int.from_bytes(data[offset : offset + 4], "big"):
        raise ValueError("Incomplete recognition frame.")
    if data[2] & 15 == 1:
        decoder = zlib.decompressobj(31)
        body = decoder.decompress(body, 262144)
        if not decoder.eof:
            raise ValueError("Oversized recognition frame.")
    text = json.loads(body).get("result", {}).get("text")
    return text, bool(data[1] & 2)


class SpeechProtocol:
    def __init__(self, provider: str, name: str, app_id: str):
        self.provider = provider
        self.name = name
        self.app_id = app_id
        self.rate = 24000 if provider not in (QWEN, VOLC, TENCENT, XFYUN) else 16000
        self.frame_ms = 40 if provider in (TENCENT, XFYUN) else 120
        self.parts: dict[str, str] = {}
        self.started = False

    def setup(self) -> str | bytes | None:
        if self.provider in (TENCENT, XFYUN):
            return None
        if self.provider == VOLC:
            body = {
                "user": {"uid": uuid.uuid4().hex},
                "audio": {
                    "format": "pcm",
                    "codec": "raw",
                    "rate": 16000,
                    "bits": 16,
                    "channel": 1,
                },
                "request": {
                    "model_name": "bigmodel",
                    "result_type": "full",
                    "enable_punc": True,
                },
            }
            return _volc_packet(0x10, json.dumps(body).encode())
        if self.provider == QWEN:
            session = {
                "modalities": ["text"],
                "input_audio_format": "pcm",
                "sample_rate": 16000,
                "turn_detection": {
                    "type": "server_vad",
                    "threshold": 0.2,
                    "silence_duration_ms": 500,
                },
            }
        else:
            session = {
                "type": "transcription",
                "audio": {
                    "input": {
                        "format": {"type": "audio/pcm", "rate": self.rate},
                        "transcription": {"model": self.name},
                        "turn_detection": None,
                    }
                },
            }
        return json.dumps(
            {"event_id": uuid.uuid4().hex, "type": "session.update", "session": session}
        )

    def audio(self, data: bytes, *, final: bool = False) -> str | bytes:
        if self.provider == TENCENT:
            return '{"type":"end"}' if final else data
        if self.provider == VOLC:
            return _volc_packet(0x22 if final else 0x20, data)
        if self.provider == XFYUN:
            body = {
                "data": {
                    "status": 2 if final else int(self.started),
                    "format": "audio/L16;rate=16000",
                    "encoding": "raw",
                    "audio": _b64(data),
                }
            }
            if not self.started:
                body["common"] = {"app_id": self.app_id}
                body["business"] = {
                    "domain": "iat",
                    "language": self.name,
                    "accent": "mandarin",
                    "vad_eos": 10000,
                }
            self.started = True
            return json.dumps(body)
        if final:
            kind = (
                "session.finish"
                if self.provider == QWEN
                else "input_audio_buffer.commit"
            )
            return json.dumps({"event_id": uuid.uuid4().hex, "type": kind})
        return json.dumps(
            {
                "event_id": uuid.uuid4().hex,
                "type": "input_audio_buffer.append",
                "audio": _b64(data),
            }
        )

    def result(self, message: str | bytes) -> tuple[str | None, bool]:
        if self.provider == VOLC and isinstance(message, bytes):
            return _volc_result(message)
        event = json.loads(message)
        kind = event.get("type", "")
        if (
            event.get("code", 0) != 0
            or event.get("error")
            or kind == "error"
            or kind.endswith(".failed")
        ):
            raise speech_rejection(event)
        if self.provider == TENCENT:
            result = event.get("result")
            if result:
                self.parts[str(result["index"])] = result["voice_text_str"]
            done = event.get("final") == 1
        elif self.provider == XFYUN:
            data = event["data"]
            result = data.get("result")
            if result:
                self.parts[str(result["sn"])] = "".join(
                    item["cw"][0]["w"] for item in result["ws"]
                )
            done = data["status"] == 2
        elif kind.startswith("conversation.item.input_audio_transcription."):
            key = event["item_id"]
            done = False
            if kind.endswith(".completed"):
                self.parts[key] = event["transcript"]
                done = self.provider != QWEN
            elif kind.endswith(".text"):
                self.parts[key] = event.get("text", "") + event.get("stash", "")
            elif kind.endswith(".delta"):
                self.parts[key] = self.parts.get(key, "") + event["delta"]
        else:
            return None, kind == "session.finished"
        if len(self.parts) > 512:
            raise ValueError("Too many speech segments.")
        return "".join(self.parts.values()), done
