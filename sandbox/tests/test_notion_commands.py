"""Only the exact personal ntn calls should reach the CLI process."""

import json
import unittest

from sandbox.runtime.notion_commands import validate

_ID = "a93df795-49ba-4d10-853c-282dfafdc783"
_DATABASE = "b" * 32
_CURSOR = "abc+def/ghi=="
_CHILDREN = f"v1/blocks/{_ID}/children"
_TEXT = [{"text": {"content": "Meeting notes"}}]
_PAGE = {"parent": {"page_id": _ID}, "properties": {"title": {"title": _TEXT}}}
_BLOCK = {"type": "paragraph", "paragraph": {"rich_text": _TEXT}}


def _post(path, body, method="POST"):
    return ["api", path, "-X", method, "--data", json.dumps(body)]


class NotionCommands(unittest.TestCase):
    def test_document_reads_and_writes(self):
        for argv in (
            _post("v1/search", {"page_size": 25}),
            _post(
                "v1/search",
                {"query": "Meeting", "page_size": 1, "start_cursor": _CURSOR},
            ),
            ["api", f"v1/pages/{_ID}", "-X", "GET"],
            ["api", f"v1/databases/{_DATABASE}", "-X", "GET"],
            ["api", _CHILDREN, "-X", "GET", "page_size==25"],
            [
                "api",
                _CHILDREN,
                "-X",
                "GET",
                "page_size==100",
                f"start_cursor=={_CURSOR}",
            ],
            _post("v1/pages", _PAGE),
            _post(_CHILDREN, {"children": [_BLOCK]}, "PATCH"),
        ):
            with self.subTest(argv=argv):
                validate(argv)

    def test_forbidden_commands_methods_headers_or_pagination(self):
        for argv in (
            ["workers", "list"],
            ["api", "v1/users/me", "-X", "GET"],
            ["api", f"v1/pages/{_ID}", "-X", "DELETE"],
            ["api", f"v1/pages/{_ID}", "-X", "GET", "--verbose"],
            ["api", f"v1/pages/{_ID}/../users", "-X", "GET"],
            ["api", f"v1/databases/{_CURSOR}", "-X", "GET"],
            ["api", _CHILDREN, "-X", "GET", "page_size==101"],
            ["api", _CHILDREN, "-X", "GET", "page_size==1", "Header:value"],
            ["api", _CHILDREN, "-X", "GET", "page_size==1", "start_cursor==a b"],
            ["api", _CHILDREN, "-X", "GET", "page_size==1", "start_cursor=="],
            [
                "api",
                "v1/search",
                "-X",
                "POST",
                "--data",
                '{"page_size":200,"page_size":10}',
            ],
            [*_post("v1/pages", _PAGE), "--verbose"],
            _post("v1/pages", _PAGE, "PATCH"),
            _post(_CHILDREN, {"children": [_BLOCK]}),
            _post("v1/search", []),
            _post("v1/search", {"page_size": 25, "start_cursor": 1}),
            _post("v1/search", {"page_size": 25, "start_cursor": "a\x1b"}),
            _post("v1/search", {"page_size": 25, "start_cursor": "a" * 4097}),
            _post("v1/search", {"page_size": True}),
            _post("v1/search", {"page_size": 25, "filter": {}}),
            _post("v1/search", {"page_size": 25, "query": "a" * 501}),
        ):
            with self.subTest(argv=argv), self.assertRaises(ValueError):
                validate(argv)

    def test_no_additional_writes_or_rich_content(self):
        for argv in (
            _post("v1/pages", {**_PAGE, "children": [_BLOCK]}),
            _post("v1/pages", {**_PAGE, "parent": {"database_id": _ID}}),
            _post("v1/pages", {**_PAGE, "properties": {"title": {"title": []}}}),
            _post(_CHILDREN, {"children": [_BLOCK, _BLOCK]}, "PATCH"),
            _post(_CHILDREN, {"children": [{**_BLOCK, "type": "embed"}]}, "PATCH"),
            _post(
                _CHILDREN,
                {
                    "children": [
                        {
                            **_BLOCK,
                            "paragraph": {"rich_text": _TEXT, "children": [_BLOCK]},
                        }
                    ]
                },
                "PATCH",
            ),
            _post(
                _CHILDREN,
                {
                    "children": [
                        {
                            **_BLOCK,
                            "paragraph": {"rich_text": [{"text": {"content": "a\0b"}}]},
                        }
                    ]
                },
                "PATCH",
            ),
        ):
            with self.subTest(argv=argv), self.assertRaises(ValueError):
                validate(argv)
