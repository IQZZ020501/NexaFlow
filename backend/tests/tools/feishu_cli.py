"""Feishu CLI argument contracts without running an authenticated client."""

import hashlib
import json
import unittest

from app.adapters.integrations.feishu_cli import prepare
from app.ports.integrations import IntegrationProviderError


class FeishuCliContracts(unittest.TestCase):
    def test_discovery_stays_local(self):
        page = prepare("list_operations", {"domain": "im", "limit": 1}, "list")
        assert isinstance(page, dict)
        self.assertEqual(len(page["operations"]), 1)
        self.assertEqual(page["next_offset"], 1)
        detail = prepare(
            "describe_operation", {"operation": "calendar.freebusys.list"}, "detail"
        )
        assert isinstance(detail, dict)
        self.assertFalse(detail["write"])
        self.assertEqual(detail["method"], "POST")

    def test_only_non_path_parameters_are_sent_in_params(self):
        argv = prepare(
            "read_api",
            {
                "operation": "calendar.events.get",
                "params": {
                    "calendar_id": "cal@example",
                    "event_id": "event-1",
                    "need_attendee": False,
                },
            },
            "read",
        )
        assert isinstance(argv, list)
        self.assertEqual(
            argv[:-1],
            [
                "api",
                "GET",
                "/open-apis/calendar/v4/calendars/cal%40example/events/event-1",
                "--as",
                "user",
                "--format",
                "json",
                "--params",
            ],
        )
        self.assertEqual(json.loads(argv[-1]), {"need_attendee": False})

    def test_read_only_post_uses_catalog_effect(self):
        body = {
            "time_min": "2026-01-02T09:00:00+08:00",
            "time_max": "2026-01-02T10:00:00+08:00",
            "user_id": "ou_example",
        }
        argv = prepare(
            "read_api", {"operation": "calendar.freebusys.list", "body": body}, "read"
        )
        assert isinstance(argv, list)
        self.assertEqual(
            argv[:3], ["api", "POST", "/open-apis/calendar/v4/freebusy/list"]
        )
        self.assertNotIn("--params", argv)
        self.assertEqual(json.loads(argv[argv.index("--data") + 1]), body)

    def test_message_content_is_one_argument_and_uuid_is_ledger_owned(self):
        body = {
            "msg_type": "text",
            "content": json.dumps({"text": "Review 'draft'\n--as bot"}),
            "uuid": "ignored",
        }
        for name, params, extra in (
            ("create", {"receive_id_type": "chat_id"}, {"receive_id": "oc_user"}),
            ("reply", {"message_id": "om_example"}, {}),
        ):
            with self.subTest(name=name):
                argv = prepare(
                    "write_api",
                    {
                        "operation": f"im.messages.{name}",
                        "params": params,
                        "body": {**body, **extra},
                    },
                    "invocation",
                )
                assert isinstance(argv, list)
                self.assertEqual(argv.count("--as"), 1)
                self.assertEqual(argv[-2], "--data")
                self.assertEqual(
                    json.loads(argv[-1]),
                    {
                        **body,
                        **extra,
                        "uuid": hashlib.sha256(b"invocation").hexdigest()[:32],
                    },
                )

    def test_disallowed_operations_and_invalid_arguments_are_rejected(self):
        for arguments in (
            {"operation": "im.messages.create"},
            {"operation": "api"},
            {"operation": "im.chats.list", "params": {"as": "bot"}},
            {"operation": "im.chats.list", "params": {"page_size": 101}},
            {"operation": "im.chats.get", "params": {"chat_id": "x/y"}},
        ):
            with (
                self.subTest(arguments=arguments),
                self.assertRaises(IntegrationProviderError),
            ):
                prepare("read_api", arguments, "invalid")


if __name__ == "__main__":
    unittest.main()
