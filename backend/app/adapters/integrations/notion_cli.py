"""Build fixed ntn requests. User text is only ever a JSON string value."""

import json
import re

from app.ports.integrations import IntegrationProviderError

_ID = re.compile(
    r"[0-9a-fA-F]{32}|[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}"
)


def _identifier(value):
    if not isinstance(value, str) or not _ID.fullmatch(value):
        raise ValueError
    return value


def _text(value, maximum):
    if (
        not isinstance(value, str)
        or len(value) > maximum
        or not value.strip()
        or "\0" in value
    ):
        raise ValueError
    value.encode("utf-8")
    return value


def _pagination(values):
    size = values.pop("page_size", 25)
    if type(size) is not int or not 1 <= size <= 100:
        raise ValueError
    page: dict[str, int | str] = {"page_size": size}
    if "start_cursor" in values:
        cursor = _text(values.pop("start_cursor"), 4096)
        if re.search(r"[\s\x00-\x1f\x7f-\x9f]", cursor):
            raise ValueError
        page["start_cursor"] = cursor
    return page


def _request(operation, values):
    if operation == "get_page":
        return ["api", f"v1/pages/{_identifier(values.pop('page_id'))}", "-X", "GET"]
    if operation == "get_database":
        return [
            "api",
            f"v1/databases/{_identifier(values.pop('database_id'))}",
            "-X",
            "GET",
        ]
    if operation == "search":
        path, method = "v1/search", "POST"
        body = _pagination(values)
        if "query" in values:
            body["query"] = _text(values.pop("query"), 500)
    elif operation == "create_page":
        path, method = "v1/pages", "POST"
        title = _text(values.pop("title"), 256)
        body = {
            "parent": {"page_id": _identifier(values.pop("parent_page_id"))},
            "properties": {"title": {"title": [{"text": {"content": title}}]}},
        }
    elif operation in ("list_children", "append_paragraph"):
        path = f"v1/blocks/{_identifier(values.pop('block_id'))}/children"
        if operation == "list_children":
            fields = [f"{key}=={value}" for key, value in _pagination(values).items()]
            return ["api", path, "-X", "GET", *fields]
        method = "PATCH"
        text = _text(values.pop("text"), 2000)
        body = {
            "children": [
                {
                    "type": "paragraph",
                    "paragraph": {"rich_text": [{"text": {"content": text}}]},
                }
            ]
        }
    else:
        raise IntegrationProviderError("Unsupported integration operation.")
    data = json.dumps(body, ensure_ascii=False, separators=(",", ":"))
    return ["api", path, "-X", method, "--data", data]


def commands(operation: str, arguments: dict) -> list[list[str]]:
    try:
        if not isinstance(arguments, dict):
            raise ValueError
        values = arguments.copy()
        argv = _request(operation, values)
        if values:
            raise ValueError
        return [argv]
    except (KeyError, TypeError, ValueError) as exc:
        raise IntegrationProviderError(
            "Invalid integration operation arguments."
        ) from exc
