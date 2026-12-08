"""Decode imported text while keeping stored Markdown canonical UTF-8."""

from codecs import BOM_UTF16_BE, BOM_UTF16_LE
from pathlib import Path


def read_import_text(path: Path) -> str:
    data = path.read_bytes()
    if data.startswith((BOM_UTF16_LE, BOM_UTF16_BE)):
        return data.decode("utf-16")
    if b"\x00" in data and len(data) % 2 == 0:
        sample = data[:512]
        even = sample[::2]
        odd = sample[1::2]
        if odd.count(0) * 4 > len(odd) and not even.count(0):
            return data.decode("utf-16-le")
        if even.count(0) * 4 > len(even) and not odd.count(0):
            return data.decode("utf-16-be")
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return data.decode("gb18030")
