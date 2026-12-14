"""Feishu CLI argument contracts without running an authenticated client."""

import hashlib
import json
import unittest
from unittest.mock import AsyncMock, call

from app.adapters.integrations import feishu
from app.adapters.integrations.feishu_cli import prepare
from app.ports.integrations import IntegrationProviderError


class FeishuReauthorization(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.current = {
            "brand": "feishu",
            "client_id": "app",
            "client_secret": "private",
            "access_token": "old-access",
            "refresh_token": "old-refresh",
        }
        self.user = {"code": 0, "data": {"open_id": "user", "name": "private-name"}}
        self.login = {
            "device_code": "device",
            "verification_uri": "https://accounts.feishu.cn/device",
        }

    async def test_reuses_app_and_checks_both_identities_without_retaining_tokens(self):
        token = {
            "access_token": "new-access",
            "scope": "offline_access search:docs:read space:document:retrieve",
        }
        request = AsyncMock(
            side_effect=[
                self.user,
                self.login,
                {"error": "slow_down"},
                token,
                self.user,
            ]
        )
        result = await feishu.authorize("reauthorize", self.current, request)
        self.assertEqual(result["authorization"]["phase"], "login")
        self.assertNotIn("user", result["authorization"].values())
        values = result["credentials"]
        self.assertEqual(
            values,
            {
                "stage": "login",
                "brand": "feishu",
                "client_id": "app",
                "client_secret": "private",
                "device_code": "device",
                "poll_seconds": 5,
                "expected_open_id": "user",
            },
        )
        pending = await feishu.authorize("poll", values, request)
        self.assertEqual(pending["credentials"], {**values, "poll_seconds": 10})
        self.assertEqual(request.await_count, 3)
        self.assertEqual(
            await feishu.authorize("poll", pending["credentials"], request), token
        )
        old_user, login, _, _, new_user = request.await_args_list
        user_url = "https://open.feishu.cn/open-apis/authen/v1/user_info"
        self.assertEqual(
            old_user,
            call("GET", user_url, headers={"Authorization": "Bearer old-access"}),
        )
        self.assertEqual(
            new_user,
            call("GET", user_url, headers={"Authorization": "Bearer new-access"}),
        )
        self.assertEqual(
            login.args,
            ("POST", "https://accounts.feishu.cn/oauth/v1/device_authorization"),
        )
        self.assertEqual(
            login.kwargs["data"],
            {"client_id": "app", "scope": " ".join(feishu.user_scopes("feishu"))},
        )

    async def test_lark_completes_without_explicit_scope_only_for_same_account(self):
        current = {**self.current, "brand": "lark"}
        login = {
            **self.login,
            "verification_uri": "https://accounts.larksuite.com/device",
        }
        token = {"access_token": "new-access"}
        for open_id in ("user", "different"):
            with self.subTest(open_id=open_id):
                request = AsyncMock(
                    side_effect=[
                        self.user,
                        login,
                        token,
                        {"data": {"open_id": open_id}},
                    ]
                )
                result = await feishu.authorize("reauthorize", current, request)
                poll = feishu.authorize("poll", result["credentials"], request)
                if open_id == "user":
                    self.assertEqual(await poll, token)
                else:
                    with self.assertRaises(IntegrationProviderError) as error:
                        await poll
                    self.assertEqual(
                        str(error.exception),
                        "Use the originally connected Feishu account. The existing connection was kept.",
                    )
                for invocation in request.await_args_list:
                    self.assertIn(".larksuite.com/", invocation.args[1])

    async def test_explicit_grant_must_cover_drive_and_search(self):
        for scope in ("", "search:docs:read", "space:document:retrieve", None):
            with self.subTest(scope=scope):
                request = AsyncMock(
                    side_effect=[
                        self.user,
                        self.login,
                        {"access_token": "new", "scope": scope},
                    ]
                )
                result = await feishu.authorize("reauthorize", self.current, request)
                with self.assertRaises(IntegrationProviderError) as error:
                    await feishu.authorize("poll", result["credentials"], request)
                self.assertEqual(
                    str(error.exception),
                    "Feishu did not grant the requested permissions. The existing connection was kept.",
                )

    async def test_rejected_or_missing_token_does_not_trigger_identity_lookup(self):
        for response in (
            {
                "error": "access_denied",
                "error_description": "private",
                "access_token": "new",
            },
            {},
        ):
            with self.subTest(keys=list(response)):
                request = AsyncMock(side_effect=[self.user, self.login, response])
                result = await feishu.authorize("reauthorize", self.current, request)
                with self.assertRaises(IntegrationProviderError) as error:
                    await feishu.authorize("poll", result["credentials"], request)
                self.assertNotIn("private", str(error.exception))
                self.assertEqual(request.await_count, 3)

    async def test_unverifiable_account_cannot_start_or_complete_reauthorization(self):
        for user in (
            {"code": 1, "data": {"open_id": "user"}},
            {"error": "invalid_token", "data": {"open_id": "user"}},
            {"data": []},
            {"data": {}},
        ):
            with self.subTest(user=user):
                request = AsyncMock(return_value=user)
                with self.assertRaises(IntegrationProviderError):
                    await feishu.authorize("reauthorize", self.current, request)
                self.assertEqual(request.await_count, 1)
                request = AsyncMock(
                    side_effect=[self.user, self.login, {"access_token": "new"}, user]
                )
                result = await feishu.authorize("reauthorize", self.current, request)
                with self.assertRaises(IntegrationProviderError):
                    await feishu.authorize("poll", result["credentials"], request)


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
