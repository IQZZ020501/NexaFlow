"""Notion CLI argument and catalog contracts, without an account."""

import json
import unittest

from jsonschema import Draft202012Validator

from app.adapters.integrations.notion_cli import commands
from app.domain.tools.integrations.notion_catalog import NOTION_OPERATIONS
from app.ports.integrations import IntegrationProviderError

_ID = "a93df795-49ba-4d10-853c-282dfafdc783"
_DATABASE = "b" * 32
_CURSOR = "abc+def/ghi=="
_TEXT = '第一行\n"--data" @file'
_CHILDREN = f"v1/blocks/{_ID}/children"
_DEFINITIONS = {entry["name"]: entry for entry in NOTION_OPERATIONS}


class NotionContracts(unittest.TestCase):
    def test_content_operations_map_to_exactly_one_fixed_request(self):
        text = [{"text": {"content": _TEXT}}]
        cases = [
            (
                "search",
                {"query": _TEXT, "start_cursor": _CURSOR},
                "POST",
                "v1/search",
                {"query": _TEXT, "start_cursor": _CURSOR, "page_size": 25},
            ),
            ("get_page", {"page_id": _ID}, "GET", f"v1/pages/{_ID}", []),
            (
                "get_database",
                {"database_id": _DATABASE},
                "GET",
                f"v1/databases/{_DATABASE}",
                [],
            ),
            (
                "list_children",
                {"block_id": _ID, "page_size": 100, "start_cursor": _CURSOR},
                "GET",
                _CHILDREN,
                ["page_size==100", f"start_cursor=={_CURSOR}"],
            ),
            (
                "create_page",
                {"parent_page_id": _ID, "title": _TEXT},
                "POST",
                "v1/pages",
                {"parent": {"page_id": _ID}, "properties": {"title": {"title": text}}},
            ),
            (
                "append_paragraph",
                {"block_id": _ID, "text": _TEXT},
                "PATCH",
                _CHILDREN,
                {"children": [{"type": "paragraph", "paragraph": {"rich_text": text}}]},
            ),
        ]
        self.assertEqual(len(NOTION_OPERATIONS), len(cases))
        for name, values, method, path, expected in cases:
            with self.subTest(operation=name):
                definition = _DEFINITIONS[name]
                self.assertEqual(
                    definition["write"], name in ("create_page", "append_paragraph")
                )
                self.assertLessEqual(len(f"notion_{name}_{'a' * 32}"), 64)
                schema = definition["input_schema"]
                Draft202012Validator.check_schema(schema)
                Draft202012Validator(schema).validate(values)
                [argv] = commands(name, values)
                self.assertEqual(argv[:4], ["api", path, "-X", method])
                if method == "GET":
                    self.assertEqual(argv[4:], expected)
                else:
                    flag, data = argv[4:]
                    self.assertEqual(flag, "--data")
                    self.assertEqual(json.loads(data), expected)
                self.rejected(name, {**values, "workspace_id": _ID})

    def test_search_and_list_defaults(self):
        [search] = commands("search", {})
        self.assertEqual(json.loads(search[-1]), {"page_size": 25})
        [children] = commands("list_children", {"block_id": _ID})
        self.assertEqual(children[4:], ["page_size==25"])

    def rejected(self, name, arguments):
        self.assertFalse(
            Draft202012Validator(_DEFINITIONS[name]["input_schema"]).is_valid(arguments)
        )
        with self.assertRaises(IntegrationProviderError):
            commands(name, arguments)

    def test_malformed_arguments_do_not_dispatch(self):
        for name, values in (
            ("get_page", {}),
            ("get_page", {"page_id": _ID + "/children"}),
            ("get_database", {"database_id": _DATABASE + "\n"}),
            ("get_database", {"database_id": _CURSOR}),
            ("get_page", {"page_id": _ID.replace("-", "", 1)}),
            ("search", {"start_cursor": ""}),
            ("search", {"start_cursor": "a b"}),
            ("search", {"start_cursor": "a\x1b"}),
            ("list_children", {"block_id": _ID, "start_cursor": "x" * 4097}),
            ("search", {"page_size": True}),
            ("search", {"query": "x" * 501}),
            ("search", []),
            ("list_children", {"block_id": _ID, "page_size": 101}),
            ("create_page", {"parent_page_id": _ID, "title": " "}),
            ("create_page", {"parent_page_id": _ID, "title": "x" * 257}),
            ("append_paragraph", {"block_id": _ID, "text": "x" * 2001}),
            ("append_paragraph", {"block_id": _ID, "text": "a\0b"}),
        ):
            with self.subTest(operation=name):
                self.rejected(name, values)
        with self.assertRaises(IntegrationProviderError):
            commands("workers", {})


if __name__ == "__main__":
    unittest.main()
