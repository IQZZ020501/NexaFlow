"""Catalog and input validation for Tencent Meeting CLI without a live account."""

import unittest

from jsonschema import Draft202012Validator
from tests.tools.tencent_cli import CASES, END, FILE, MEETING, START

from app.adapters.integrations.tencent_cli import commands
from app.domain.tools.integrations.tencent_catalog import TENCENT_OPERATIONS
from app.ports.integrations import IntegrationProviderError


class TencentContracts(unittest.TestCase):
    def test_every_advertised_tool_has_a_valid_bounded_contract(self):
        definitions = {entry["name"]: entry for entry in TENCENT_OPERATIONS}
        self.assertEqual(len(definitions), 35)
        self.assertEqual(set(definitions), {case[0] for case in CASES})
        for operation, arguments, _ in CASES:
            with self.subTest(operation=operation):
                schema = definitions[operation]["input_schema"]
                Draft202012Validator.check_schema(schema)
                validator = Draft202012Validator(schema)
                self.assertLessEqual(len(f"tencent_meeting_{operation}_{'a' * 32}"), 64)
                for identity in (
                    "operator_id",
                    "userid",
                    "access_token",
                    "device_id",
                    "url",
                ):
                    self.assertFalse(
                        validator.is_valid({**arguments, identity: "forged"})
                    )

    def test_invalid_paths_and_times_never_dispatch(self):
        for operation, arguments in (
            ("get_meeting", {"meeting_id": "../other"}),
            ("record_minutes", {"record_file_id": "x/y"}),
            ("export_result", {"job_id": "?token=other"}),
            (
                "create_meeting",
                {"subject": "Review", "start_time": END, "end_time": START},
            ),
            (
                "create_meeting",
                {
                    "subject": "Review",
                    "start_time": "2026-11-20T14:00:00",
                    "end_time": END,
                },
            ),
            (
                "create_meeting",
                {"subject": "Review", "start_time": "invalid", "end_time": END},
            ),
            ("not_a_tool", {}),
        ):
            with self.subTest(operation=operation, arguments=arguments):
                with self.assertRaises(IntegrationProviderError):
                    commands(operation, arguments)

    def test_search_time_filters_and_transcript_ranges_are_explicit(self):
        [search] = commands(
            "search_meetings", {"query": "budget", "start_time": START, "end_time": END}
        )
        self.assertIn(f"--start={START}", search)
        self.assertIn(f"--end={END}", search)
        self.assertIn("--query=budget", search)
        [transcript] = commands(
            "transcript_get", {**FILE, "pid": "next-paragraph", "limit": 20}
        )
        self.assertEqual(
            transcript,
            [
                "record",
                "content",
                "--action=transcript",
                "--format=json",
                "--record-file-id=file-123",
                "--pid=next-paragraph",
                "--limit=20",
            ],
        )

    def test_omitted_search_times_use_provider_defaults(self):
        for operation in ("search_records", "search_minutes"):
            [argv] = commands(operation, {"page_size": 1})
            self.assertFalse(
                any(arg.startswith(("--start=", "--end=")) for arg in argv)
            )

    def test_schemas_reject_oversized_batches_unsafe_settings_and_missing_identifiers(
        self,
    ):
        definitions = {entry["name"]: entry for entry in TENCENT_OPERATIONS}
        for operation, arguments in (
            ("list_meetings", {"page_size": 21}),
            ("participants", {**MEETING, "page_size": 101}),
            ("add_invitees", {**MEETING, "invitees": []}),
            (
                "call_members",
                {**MEETING, "users": [f"member-{index}" for index in range(21)]},
            ),
            ("add_invitees", {**MEETING, "invitees": ["same", "same"]}),
            ("update_meeting", MEETING),
            ("update_meeting", {**MEETING, "settings": {"unrecognized": True}}),
            ("update_meeting", {**MEETING, "meeting_type": 1}),
            (
                "update_meeting",
                {**MEETING, "meeting_type": 0, "sub_meeting_id": "one-instance"},
            ),
            (
                "cancel_meeting",
                {**MEETING, "meeting_type": 1, "sub_meeting_id": "one-instance"},
            ),
            ("get_minutes", {}),
            (
                "create_meeting",
                {
                    "subject": "Review",
                    "start_time": START,
                    "end_time": END,
                    "meeting_type": 1,
                },
            ),
            (
                "create_meeting",
                {
                    "subject": "Review",
                    "start_time": START,
                    "end_time": END,
                    "meeting_type": 1,
                    "recurring_rule": {
                        "recurring_type": 4,
                        "until_type": 1,
                        "until_count": 51,
                    },
                },
            ),
        ):
            with self.subTest(operation=operation):
                self.assertTrue(
                    list(
                        Draft202012Validator(
                            definitions[operation]["input_schema"]
                        ).iter_errors(arguments)
                    )
                )


def load_tests(loader, tests, pattern):
    tests.addTests(loader.loadTestsFromName("tests.tools.tencent_cli"))
    return tests


if __name__ == "__main__":
    unittest.main()
