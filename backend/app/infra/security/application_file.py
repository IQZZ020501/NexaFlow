"""Portable .nf envelopes, with read-only support for legacy encrypted files."""

from hashlib import sha256
from struct import Struct

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

_HEADER = b"NEXAFLOW\x02"
_BODY_OFFSET = len(_HEADER) + sha256().digest_size
_LEGACY_HEADER = Struct(">8sB16s12s")  # Magic, version, salt, nonce.


class LegacyFileKeyError(ValueError):
    """A v1 file requires the key from the deployment that exported it."""


def is_legacy_application_file(data: bytes) -> bool:
    return data.startswith(b"NEXAFLOW\x01")


def pack_application_file(document: bytes) -> bytes:
    # This checksum detects damaged files. It does not authenticate the author.
    return _HEADER + sha256(_HEADER + document).digest() + document


def unpack_application_file(data: bytes, *, legacy_key: str | None = None) -> bytes:
    if is_legacy_application_file(data):
        return _read_legacy_file(data, legacy_key)
    if not data.startswith(_HEADER) or len(data) <= _BODY_OFFSET:
        raise ValueError("Unsupported or truncated .nf file.")
    document = data[_BODY_OFFSET:]
    if sha256(_HEADER + document).digest() != data[len(_HEADER) : _BODY_OFFSET]:
        raise ValueError("Invalid .nf checksum.")
    return document


def _read_legacy_file(data: bytes, secret: str | None) -> bytes:
    if len(data) < _LEGACY_HEADER.size + 16:
        raise ValueError("Truncated .nf file.")
    if not secret:
        raise LegacyFileKeyError
    header = data[: _LEGACY_HEADER.size]
    _, _, salt, nonce = _LEGACY_HEADER.unpack(header)
    key = HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=salt,
        info=b"nexaflow.application.file.v1",
    ).derive(secret.encode())
    try:
        return AESGCM(key).decrypt(nonce, data[_LEGACY_HEADER.size :], header)
    except InvalidTag:
        raise LegacyFileKeyError from None
