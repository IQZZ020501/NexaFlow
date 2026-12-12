"""Offline contracts for the tmeet business command adapter."""

import unittest

from jsonschema import Draft202012Validator

from app.adapters.integrations.tencent_cli import commands
from app.domain.tools.integrations.tencent_catalog import TENCENT_OPERATIONS
from app.ports.integrations import IntegrationProviderError

START, END = "2026-11-20T14:00:00+08:00", "2026-11-20T15:00:00+08:00"
CREATE = {"subject": "Review", "start_time": START, "end_time": END}
MEETING = {"meeting_id": "meeting-123"}
INVITEES = {**MEETING, "invitees": ["a", "b"]}
MEMBERS = {**MEETING, "users": ["a", "b"]}
FILE = {"record_file_id": "file-123"}
SHARE = {"share_url": "https://meeting.tencent.com/share/example"}
PAGE = {"page_token": "next+/=opaque", "page_size": 2}
CASES = [
    ("list_meetings", PAGE, "meeting list"),
    ("get_meeting", MEETING, "meeting get"),
    ("get_by_code", {"meeting_code": "123456789"}, "meeting get"),
    ("list_ended", PAGE, "meeting list-ended"),
    ("search_meetings", PAGE, "meeting search"),
    ("create_meeting", CREATE, "meeting create"),
    ("update_meeting", {**MEETING, "subject": "Review"}, "meeting update"),
    ("cancel_meeting", MEETING, "meeting cancel"),
    ("list_invitees", {**MEETING, **PAGE}, "meeting invitees-list"),
    ("add_invitees", INVITEES, "meeting invitees-add"),
    ("remove_invitees", INVITEES, "meeting invitees-remove"),
    ("replace_invites", INVITEES, "meeting invitees-replace"),
    ("search_records", PAGE, "record search"),
    ("record_download", {"meeting_record_id": "g"}, "record access --action=address"),
    ("record_minutes", FILE, "record content --action=minutes"),
    ("record_todos", FILE, "record content --action=todos"),
    ("transcript_get", FILE, "record content --action=transcript"),
    (
        "transcript_find",
        {**FILE, "text": "review"},
        "record content --action=transcript",
    ),
    ("transcript_part", FILE, "record content --action=paragraphs"),
    ("record_timeline", FILE, "record content --action=timeline"),
    ("minutes_by_url", SHARE, "record content --action=minutes"),
    ("transcript_url", SHARE, "record content --action=transcript"),
    ("participants", {**MEETING, **PAGE}, "report participants"),
    ("waiting_log", MEETING, "report waiting-room-log"),
    ("export_members", MEETING, "report participants-export"),
    ("export_result", {"job_id": "j"}, "report job-result"),
    ("search_contacts", {"username": "member"}, "contact search"),
    ("lookup_email", {"emails": ["member@example.com"]}, "contact lookup-by-email"),
    ("lookup_phone", {"phones": ["13800000000"]}, "contact lookup-by-phone"),
    ("call_members", MEMBERS, "control call"),
    ("kick_members", MEMBERS, "control kick"),
    ("waiting_control", {**MEMBERS, "operate_type": "expel"}, "control waiting-room"),
    ("search_minutes", PAGE, "minutes search"),
    ("get_minutes", MEETING, "minutes get"),
    ("live_minutes", {"minute_id": "m", **PAGE}, "minutes get --short-summary=true"),
]


class TencentCliTests(unittest.TestCase):
    def test_every_catalog_entry_has_a_fixed_command_and_no_auth_arguments(self):
        schemas = {op["name"]: op["input_schema"] for op in TENCENT_OPERATIONS}
        self.assertEqual(set(schemas), {case[0] for case in CASES})
        for operation, arguments, prefix in CASES:
            with self.subTest(operation=operation):
                Draft202012Validator(schemas[operation]).validate(arguments)
                [argv] = commands(operation, arguments)
                self.assertEqual(argv[: len(prefix.split())], prefix.split())
                self.assertIn("--format=json", argv)
                if "page_token" in arguments:
                    self.assertIn("--page-token=next+/=opaque", argv)
                    self.assertIn("--page-size=2", argv)
                with self.assertRaises(IntegrationProviderError):
                    commands(operation, {**arguments, "access_token": "untrusted"})

    def test_free_text_is_one_value_and_explicit_false_is_preserved(self):
        subject = "--attachment=/tmp/file\n'quoted' $(echo test)"
        [argv] = commands(
            "create_meeting",
            {
                **CREATE,
                "subject": subject,
                "invitees": ["a", "b"],
                "password": "1234",
                "settings": {
                    "auto_in_waiting_room": False,
                    "only_user_join_type": 2,
                    "allow_screen_shared_watermark": False,
                    "audio_watermark": True,
                },
                "recurring_rule": {
                    "recurring_type": 1,
                    "until_type": 0,
                    "until_date": END,
                },
            },
        )
        self.assertCountEqual(
            argv,
            [
                "meeting",
                "create",
                "--format=json",
                f"--subject={subject}",
                f"--start={START}",
                f"--end={END}",
                "--password=1234",
                "--invitees=a,b",
                "--waiting-room=false",
                "--join-type=2",
                "--water-mark-type=2",
                "--audio-watermark=true",
                "--meeting-type=1",
                "--recurring-type=1",
                "--until-type=0",
                f"--until-date={END}",
            ],
        )
        [argv] = commands("record_minutes", {**FILE, "password": "--help"})
        self.assertIn("--pwd=--help", argv)
        [argv] = commands("kick_members", {**MEMBERS, "allow_rejoin": False})
        self.assertIn("--allow-rejoin=false", argv)
        self.assertIn("--users=a,b", argv)

    def test_one_occurrence_and_full_series_cancellation_remain_distinct(self):
        occurrence = {**MEETING, "sub_meeting_id": "one"}
        [argv] = commands("update_meeting", {**occurrence, "start_time": START})
        self.assertIn("--meeting-type=1", argv)
        self.assertIn("--sub-meeting-id=one", argv)
        self.assertNotIn("--meeting-type=1", commands("cancel_meeting", occurrence)[0])
        [argv] = commands("cancel_meeting", {**MEETING, "meeting_type": 1})
        self.assertIn("--meeting-type=1", argv)

    def test_replace_can_explicitly_clear_and_live_minutes_use_transient_paging(self):
        [argv] = commands("replace_invites", {**MEETING, "invitees": []})
        self.assertIn("--invitees=", argv)
        [argv] = commands("live_minutes", {"minute_id": "minute", "page_size": 300})
        self.assertIn("--short-summary=true", argv)
        self.assertIn("--page-size=300", argv)

    def test_supported_settings_and_keys_match_cli_constraints(self):
        schemas = {op["name"]: op["input_schema"] for op in TENCENT_OPERATIONS}
        for operation, arguments in (
            ("create_meeting", {**CREATE, "settings": {"auto_record_type": "local"}}),
            ("get_minutes", {**MEETING, "minute_id": "other"}),
            ("record_minutes", {**FILE, "lang": "unsupported"}),
        ):
            with self.subTest(operation=operation):
                self.assertFalse(
                    Draft202012Validator(schemas[operation]).is_valid(arguments)
                )

    def test_rejects_invalid_business_arguments_and_unapproved_flags(self):
        for operation, arguments in (
            ("auth login", {}),
            ("get_meeting", {}),
            ("get_meeting", {"meeting_id": "../other"}),
            ("record_minutes", {**FILE, "action": "sharing"}),
            ("create_meeting", {**CREATE, "attachment": "/tmp/file"}),
            ("update_meeting", {**MEETING, "settings": {"attachment_add": "file"}}),
            ("create_meeting", {**CREATE, "recurring_rule": {"extra": "wrong"}}),
            ("create_meeting", {**CREATE, "settings": {"auto_record_type": "local"}}),
            ("create_meeting", {**CREATE, "start_time": END, "end_time": START}),
            ("list_meetings", {"start_time": "2026-12-01T09:00"}),
            ("search_meetings", {"query": "a\0b"}),
            ("lookup_email", {"emails": ["a,b"]}),
            ("add_invitees", {**MEETING, "invitees": []}),
            ("cancel_meeting", {**MEETING, "meeting_type": 1, "sub_meeting_id": "one"}),
            (
                "waiting_control",
                {**MEMBERS, "operate_type": "enter-meeting", "allow_rejoin": False},
            ),
            ("get_minutes", {**MEETING, "minute_id": "minute"}),
            ("live_minutes", {"minute_id": "m", "page_size": 301}),
        ):
            with self.subTest(operation=operation, arguments=arguments):
                with self.assertRaises(IntegrationProviderError):
                    commands(operation, arguments)


if __name__ == "__main__":
    unittest.main()
