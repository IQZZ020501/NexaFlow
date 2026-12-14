"""Notion content operations exposed through the official ntn CLI."""


def _operation(name, description, properties, required=(), *, write=False):
    return {
        "name": name,
        "description": description,
        "write": write,
        "input_schema": {
            "type": "object",
            "properties": properties,
            "required": list(required),
            "additionalProperties": False,
        },
    }


def _text(maximum):
    return {
        "type": "string",
        "minLength": 1,
        "maxLength": maximum,
        "pattern": r"\S",
        "not": {"pattern": r"\u0000"},
    }


_ID = {
    "type": "string",
    "minLength": 32,
    "maxLength": 36,
    "pattern": (
        r"^(?:[0-9a-fA-F]{32}|[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}"
        r"[0-9a-fA-F]{12})(?![\s\S])"
    ),
}
_PAGINATION = {
    "page_size": {"type": "integer", "minimum": 1, "maximum": 100, "default": 25},
    "start_cursor": {
        "type": "string",
        "minLength": 1,
        "maxLength": 4096,
        "not": {"pattern": r"[\s\u0000-\u001f\u007f-\u009f]"},
        "description": "Pass next_cursor from the previous response unchanged.",
    },
}

NOTION_OPERATIONS = [
    _operation(
        "search",
        "Find accessible Notion pages and data sources by title. Omit query to list shared content.",
        {"query": _text(500), **_PAGINATION},
    ),
    _operation(
        "get_page",
        "Get page properties and metadata. Use list_children to read the page body.",
        {"page_id": _ID},
        ("page_id",),
    ),
    _operation(
        "list_children",
        "Read one level of content under a page or block. Pass its ID as block_id.",
        {"block_id": _ID, **_PAGINATION},
        ("block_id",),
    ),
    _operation(
        "get_database",
        "Get database metadata and data sources by database ID.",
        {"database_id": _ID},
        ("database_id",),
    ),
    _operation(
        "create_page",
        "Create a titled child page under an existing Notion page.",
        {"parent_page_id": _ID, "title": _text(256)},
        ("parent_page_id", "title"),
        write=True,
    ),
    _operation(
        "append_paragraph",
        "Append a single plain-text paragraph to a Notion page or block.",
        {"block_id": _ID, "text": _text(2000)},
        ("block_id", "text"),
        write=True,
    ),
]
