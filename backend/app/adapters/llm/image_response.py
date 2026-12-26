"""Read data[0].b64_json without retaining a provider's unrelated image data."""

import asyncio
import codecs
import io
import json
import re

from app.ports.llm import ModelProviderError

_IMAGE_PATH = ("data", 0, "b64_json")
_SPECIAL = re.compile(r'["\\\x00-\x1f]')
_NON_SPACE = re.compile(r"[^ \t\r\n]")
_DIGITS = re.compile("[0-9]+")


class ImageResponseReader:
    """Suspend at chunk boundaries, including inside UTF-8 and JSON escapes."""

    def __init__(self, max_image_chars: int):
        self._max_image_chars = max_image_chars
        self._utf8 = codecs.getincrementaldecoder("utf-8-sig")()
        self._text = ""
        self._pos = 0
        self._encoded: str | None = None

    async def read(self, response, progress: dict) -> str | None:
        # Keep the suspended generator local so an interrupted transfer releases
        # its partial image immediately. A fixed HTTP chunk size can stall at EOF.
        parser = self._value(_IMAGE_PATH)
        async for chunk in response.iter_bytes():
            progress["received_bytes"] += len(chunk)
            if await asyncio.to_thread(self._feed, parser, chunk):
                return self._encoded
        raise ModelProviderError("Image model returned an incomplete JSON response.")

    def _feed(self, parser, chunk: bytes) -> bool:
        """Return True at the end of the object, even if HTTP EOF never arrives."""
        try:
            self._text = self._text[self._pos :] + self._utf8.decode(chunk)
            self._pos = 0
            if next(parser, True):
                if _NON_SPACE.search(self._text, self._pos) or self._utf8.getstate()[0]:
                    raise ValueError
                return True
            return False
        except (ValueError, RecursionError) as exc:
            raise ModelProviderError(
                "Image model returned an invalid JSON response."
            ) from exc

    def _next(self):
        while not (match := _NON_SPACE.search(self._text, self._pos)):
            self._pos = len(self._text)
            yield
        self._pos = match.end()
        return match[0]

    def _value(self, path: tuple[str | int, ...] | None):
        # None skips a subtree. An empty path selects the image string itself.
        token = yield from self._next()
        if path is not None:
            # Match json.loads' last-key-wins behavior for repeated fields.
            self._encoded = None
        if token == '"':
            if path == ():
                self._encoded = yield from self._string(image=True)
            else:
                yield from self._string()
        elif token in "{[":
            end = "}" if token == "{" else "]"
            if (yield from self._next()) == end:
                return
            self._pos -= 1
            index = 0
            while True:
                if token == "{":
                    if (yield from self._next()) != '"':
                        raise ValueError
                    expected = path[0] if path and isinstance(path[0], str) else ""
                    key = yield from self._string(key_length=len(expected))
                    if (yield from self._next()) != ":":
                        raise ValueError
                else:
                    key = index
                    index += 1
                child = path[1:] if path and key == path[0] else None
                yield from self._value(child)
                separator = yield from self._next()
                if separator == end:
                    return
                if separator != ",":
                    raise ValueError
        elif token in "tfn":
            literal = {"t": "rue", "f": "alse", "n": "ull"}[token]
            while len(self._text) - self._pos < len(literal):
                yield
            if not self._text.startswith(literal, self._pos):
                raise ValueError
            self._pos += len(literal)
        else:
            self._pos -= 1
            yield from self._number()

    def _take(self, chars: str):
        while self._pos == len(self._text):
            yield
        if self._text[self._pos] in chars:
            self._pos += 1
            return True
        return False

    def _digits(self):
        if not (yield from self._take("0123456789")):
            raise ValueError
        while True:
            if match := _DIGITS.match(self._text, self._pos):
                self._pos = match.end()
            if self._pos < len(self._text):
                return
            yield

    def _number(self):
        yield from self._take("-")
        if not (yield from self._take("0")):
            yield from self._digits()
        if (yield from self._take(".")):
            yield from self._digits()
        if (yield from self._take("eE")):
            yield from self._take("+-")
            yield from self._digits()

    def _string(self, *, key_length: int = 0, image: bool = False):
        """Keep just a candidate key or the image. Skip even very long strings."""
        limit = self._max_image_chars if image else key_length
        value = io.StringIO() if limit else None
        while True:
            if self._pos == len(self._text):
                yield
                continue
            match = _SPECIAL.search(self._text, self._pos)
            end = match.start() if match else len(self._text)
            escaped = match is not None and match[0] == "\\"
            if value is not None:
                length = end - self._pos + int(escaped)
                if value.tell() + length <= limit:
                    value.write(self._text[self._pos : end])
                elif image:
                    raise ModelProviderError(
                        "Image model returned no usable PNG image."
                    )
                else:
                    value = None
            self._pos = end
            if escaped:
                while len(self._text) - self._pos < 2:
                    yield
                length = 6 if self._text[self._pos + 1] == "u" else 2
                while len(self._text) - self._pos < length:
                    yield
                escape = self._text[self._pos : self._pos + length]
                decoded = json.loads(f'"{escape}"')
                if value is not None:
                    value.write(decoded)
                self._pos += length
            elif match and match[0] != '"':
                raise ValueError
            if match and match[0] == '"':
                self._pos += 1
                return value.getvalue() if value is not None else None
