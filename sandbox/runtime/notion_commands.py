"""Allow only the Notion content requests supported by the personal integration."""

import json
import re

_ID = r"(?:[0-9a-fA-F]{32}|[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12})"
_CHILDREN = re.compile(rf"v1/blocks/{_ID}/children")
_CURSOR = r"[^\s\x00-\x1f\x7f-\x9f]{1,4096}"


def _fields(pairs):
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError
    return fields


def _only(value, key):
    if not isinstance(value, dict) or value.keys() != {key}:
        raise ValueError
    return value[key]


def _single(items):
    if not isinstance(items, list) or len(items) != 1:
        raise ValueError
    return items[0]


def _text(value, maximum):
    if (
        not isinstance(value, str)
        or len(value) > maximum
        or not value.strip()
        or "\0" in value
    ):
        raise ValueError
    value.encode("utf-8")


def _validate_body(path, method, body):
    if method == "POST" and path == "v1/search":
        if body.keys() - {"query", "page_size", "start_cursor"}:
            raise ValueError
        size = body.get("page_size")
        if type(size) is not int or not 1 <= size <= 100:
            raise ValueError
        if "start_cursor" in body and not re.fullmatch(_CURSOR, body["start_cursor"]):
            raise ValueError
        if "query" in body:
            _text(body["query"], 500)
        return
    if method == "POST" and path == "v1/pages":
        if body.keys() != {"parent", "properties"} or not re.fullmatch(
            _ID, _only(body["parent"], "page_id")
        ):
            raise ValueError
        title = _only(body["properties"], "title")
        rich_text = _only(title, "title")
        maximum = 256
    elif method == "PATCH" and _CHILDREN.fullmatch(path):
        block = _single(_only(body, "children"))
        if (
            not isinstance(block, dict)
            or block.keys() != {"type", "paragraph"}
            or block["type"] != "paragraph"
        ):
            raise ValueError
        rich_text = _only(block["paragraph"], "rich_text")
        maximum = 2000
    else:
        raise ValueError
    text = _only(_single(rich_text), "text")
    _text(_only(text, "content"), maximum)


def validate(argv):
    if len(argv) < 4 or argv[0] != "api" or argv[2] != "-X":
        raise ValueError
    path, method = argv[1], argv[3]
    if method == "GET":
        if len(argv) == 4 and re.fullmatch(rf"v1/(?:pages|databases)/{_ID}", path):
            return
        if (
            not _CHILDREN.fullmatch(path)
            or len(argv) not in (5, 6)
            or not re.fullmatch(r"page_size==(?:[1-9][0-9]?|100)", argv[4])
            or len(argv) == 6
            and not re.fullmatch(rf"start_cursor=={_CURSOR}", argv[5])
        ):
            raise ValueError
        return
    if len(argv) != 6 or argv[4] != "--data":
        raise ValueError
    try:
        body = json.loads(argv[5], object_pairs_hook=_fields)
        if not isinstance(body, dict):
            raise TypeError
        _validate_body(path, method, body)
    except (TypeError, RecursionError) as exc:
        raise ValueError from exc
