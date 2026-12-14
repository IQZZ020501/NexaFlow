"""GitHub CLI contracts and isolated argument mapping, without a live account."""

import unittest

from jsonschema import Draft202012Validator

from app.adapters.integrations.github_cli import commands
from app.domain.tools.integrations.github_catalog import GITHUB_OPERATIONS
from app.ports.integrations import IntegrationProviderError

_REPO = {"repo": "example-org/demo.app"}
_ITEM = {**_REPO, "number": 14}
_ROOT = "/repos/example-org/demo.app"
_PAGE = ("page=1", "per_page=10")
_BODY = "@someone please check {owner}\n--input=literal"
_DEFINITIONS = {entry["name"]: entry for entry in GITHUB_OPERATIONS}


class GitHubContracts(unittest.TestCase):
    def test_all_tools_have_one_fixed_request_and_matching_effect(self):
        reads = [
            ("list_repos", {}, "/user/repos", _PAGE),
            ("get_repo", _REPO, _ROOT, ()),
            ("list_issues", _REPO, f"{_ROOT}/issues", ("state=open", *_PAGE)),
            ("get_issue", _ITEM, f"{_ROOT}/issues/14", ()),
            (
                "list_pulls",
                {**_REPO, "page": 2, "per_page": 100, "state": "closed"},
                f"{_ROOT}/pulls",
                ("state=closed", "page=2", "per_page=100"),
            ),
            ("get_pull", _ITEM, f"{_ROOT}/pulls/14", ()),
            ("list_commits", _REPO, f"{_ROOT}/commits", _PAGE),
            ("list_runs", _REPO, f"{_ROOT}/actions/runs", _PAGE),
            ("list_releases", _REPO, f"{_ROOT}/releases", _PAGE),
            ("list_comments", _ITEM, f"{_ROOT}/issues/14/comments", _PAGE),
        ]
        writes = [
            (
                "create_issue",
                {**_REPO, "body": _BODY, "title": "复核 = 1"},
                f"{_ROOT}/issues",
                ("title=复核 = 1", f"body={_BODY}"),
            ),
            (
                "add_comment",
                {**_ITEM, "body": _BODY},
                f"{_ROOT}/issues/14/comments",
                (f"body={_BODY}",),
            ),
        ]
        self.assertEqual(len(GITHUB_OPERATIONS), len(reads) + len(writes))
        for method, cases in (("GET", reads), ("POST", writes)):
            for operation, arguments, path, fields in cases:
                with self.subTest(operation=operation):
                    entry = _DEFINITIONS[operation]
                    self.assertEqual(entry["write"], method == "POST")
                    self.assertLessEqual(len(f"github_{operation}_{'a' * 32}"), 64)
                    schema = entry["input_schema"]
                    Draft202012Validator.check_schema(schema)
                    Draft202012Validator(schema).validate(arguments)
                    expected = ["api", "--method", method, path]
                    for field in fields:
                        expected.extend(["--raw-field", field])
                    self.assertEqual(commands(operation, arguments), [expected])
                    self.rejected(operation, {**arguments, "url": "other"})

    def rejected(self, operation, arguments):
        schema = _DEFINITIONS[operation]["input_schema"]
        self.assertFalse(Draft202012Validator(schema).is_valid(arguments))
        with self.assertRaises(IntegrationProviderError):
            commands(operation, arguments)

    def test_issue_body_is_optional_and_title_is_literal(self):
        [argv] = commands("create_issue", {"repo": "a/.github", "title": "--help"})
        self.assertEqual(
            argv,
            [
                "api",
                "--method",
                "POST",
                "/repos/a/.github/issues",
                "--raw-field",
                "title=--help",
            ],
        )

    def test_repository_path_requires_two_unambiguous_segments(self):
        for repo in (
            "org",
            "/org/name",
            "org/",
            "../name",
            "org/.",
            "org/..",
            "org/name/issues",
            "org/%2e",
            "org/name?x",
            "org/name#fragment",
            "org/name\n",
            "--hostname/x",
            "org/{branch}",
            "org/a b",
            "org/a\\b",
            "a" * 40 + "/repo",
            "org/" + "b" * 101,
            None,
        ):
            with self.subTest(repo=repo):
                self.rejected("get_repo", {"repo": repo})

    def test_missing_invalid_and_oversized_fields_are_rejected(self):
        for operation, arguments in (
            ("get_repo", {}),
            ("get_issue", _REPO),
            ("get_issue", {**_REPO, "number": 0}),
            ("get_pull", {**_REPO, "number": True}),
            ("get_pull", {**_REPO, "number": 2147483648}),
            ("list_repos", {"page": 10001}),
            ("list_repos", {"per_page": 101}),
            ("list_issues", {**_REPO, "state": "merged"}),
            ("list_runs", {**_REPO, "state": "open"}),
            ("list_commits", {**_REPO, "page": "1"}),
            ("create_issue", {**_REPO, "title": "a\nb"}),
            ("create_issue", {**_REPO, "title": "a" * 257}),
            ("create_issue", {**_REPO, "title": "   "}),
            ("add_comment", _ITEM),
            ("add_comment", {**_ITEM, "body": "a" * 16001}),
            ("add_comment", {**_ITEM, "body": "a\0b"}),
            ("add_comment", {**_ITEM, "body": "\n "}),
            ("add_comment", {**_ITEM, "body": None}),
            ("list_repos", []),
        ):
            with self.subTest(operation=operation):
                self.rejected(operation, arguments)
        with self.assertRaises(IntegrationProviderError):
            commands("api", {})


if __name__ == "__main__":
    unittest.main()
