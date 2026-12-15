"""Exercise the private CLI job protocol through small, offline test programs."""

import base64
import io
import json
import sys
import tempfile
import textwrap
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

from sandbox.runtime import cli_job, job

_LOGIN_URL = (
    "https://meeting.tencent.com/marketplace/tencentmeeting-cli-auth.html?code=ABC-123"
)
_PROFILE = {
    "config/config.json": "e30=",
    "config/.machine_id": "bWFjaGluZQ==",
    "data/master.key": "a2V5",
    "data/user.enc": "ZGF0YQ==",
}
_DIDA = {
    "provider": "dida",
    "version": "0.1.16",
    "credentials": {"access_token": "private-dida"},
    "argv": ["project", "list", "--json"],
}
_FEISHU = {
    "provider": "feishu",
    "version": "1.0.100",
    "credentials": {
        "brand": "lark",
        "client_id": "app",
        "access_token": "private-lark",
    },
    "argv": [
        "api",
        "GET",
        "/open-apis/im/v1/chats",
        "--as",
        "user",
        "--format",
        "json",
    ],
}
_TMEET = {
    "provider": "tencent_meeting",
    "version": "1.1.4",
    "credentials": {"profile": _PROFILE},
    "argv": ["meeting", "list", "--format=json"],
}
_GITHUB = {
    "provider": "github",
    "version": "2.106.1",
    "credentials": {"access_token": "test_github_grant"},
    "argv": ["api", "--method", "GET", "/repos/owner/repo"],
}
_NOTION = {
    "provider": "notion",
    "version": "0.23.38",
    "credentials": {"access_token": "test_notion_grant"},
    "argv": ["api", "v1/search", "-X", "POST", "--data", '{"page_size":25}'],
}
_NOTION_LOGIN = (
    "Open this URL in your browser to log in:\n\n"
    "  https://app.notion.com/workers/cli-login?verificationCode=ABC-DEF\n\n"
    "Confirm that this verification code matches what you see in the browser:\n\n"
    "  ABC-DEF\n\nThen run this command to complete login:\n\n  ntn login poll"
)
_FAILED = {"ok": False, "started": False, "unauthorized": False}


class CliJobTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.script = root / "program.py"
        self.output = self.enterContext(redirect_stdout(io.StringIO()))
        self.prepare = self.enterContext(
            patch.object(
                cli_job.cli_install,
                "prepare",
                return_value=([sys.executable, "-I", str(self.script)], "a" * 64),
            )
        )

    def invoke(self, script, spec=_DIDA, *, timeout=3000, **options):
        self.script.write_text(
            "import os, sys, json, time\nfrom pathlib import Path\n"
            + textwrap.dedent(script)
        )
        return job.execute(
            {
                "integration_cli": {
                    "action": "invoke",
                    "digest": "a" * 64,
                    **spec,
                    **options,
                },
                "limits": {"timeout_ms": timeout},
            }
        )

    def test_install_and_protocol_errors_do_not_expose_diagnostics(self):
        request = {
            "integration_cli": {
                "provider": "dida",
                "version": "0.1.16",
                "action": "install",
            }
        }
        with patch.object(cli_job.cli_install, "_arch", return_value="amd64"):
            self.assertEqual(
                job.execute(request), {"ok": True, "digest": "a" * 64, "arch": "amd64"}
            )
        self.assertEqual(
            self.prepare.call_args.kwargs, {"install": True, "digest": None}
        )
        self.assertEqual(job.execute({**request, "command": {}}), _FAILED)
        self.assertEqual(job.execute({**request, "limits": None}), _FAILED)
        self.prepare.side_effect = ValueError("private-diagnostic")
        self.assertEqual(
            job.execute(request), {**_FAILED, "install_error": "verification"}
        )
        self.assertEqual(self.output.getvalue(), "")

    def test_dida_reads_only_private_profile_and_returns_json(self):
        result = self.invoke("""
            home = Path.home()
            assert home == Path.cwd()
            config = home / ".config/dida-cli/config.json"
            assert config.stat().st_mode & 0o777 == 0o600
            assert json.loads(config.read_text()) == {"access_token": "private-dida"}
            assert "private-dida" not in str(os.environ) + str(sys.argv)
            assert sys.argv[1:] == ["project", "list", "--json"]
            print("private-diagnostic", file=sys.stderr)
            print('[{"name":"Inbox"}]')
        """)
        self.assertEqual(result, {"ok": True, "payload": [{"name": "Inbox"}]})
        self.assertFalse(self.prepare.call_args.args[2].exists())
        self.assertEqual(self.output.getvalue(), "")

    def test_dida_non_json_and_partial_batch_results(self):
        self.assertEqual(
            self.invoke(
                "print('done')",
                argv=["task", "complete", "--", "p", "t"],
                output="empty",
            ),
            {"ok": True, "payload": {}},
        )
        args = {
            "argv": ["task", "complete-batch", "--json", "--tasks=t1,t2"],
            "output": "batch",
        }
        partial = {"completed": ["t1"], "failed": ["t2"]}
        self.assertEqual(
            self.invoke(f"print(json.dumps({partial!r})); sys.exit(1)", **args),
            {"ok": True, "payload": partial},
        )
        self.assertFalse(self.invoke("print('{}'); sys.exit(1)", **args)["ok"])

    def test_lark_user_grant_and_single_argument_json(self):
        raw = json.dumps({"message": "quoted --format raw"})
        result = self.invoke(
            """
            assert os.environ["LARKSUITE_CLI_BRAND"] == "lark"
            assert os.environ["LARKSUITE_CLI_STRICT_MODE"] == "user"
            assert os.environ["LARKSUITE_CLI_APP_ID"] == "app"
            assert os.environ["LARKSUITE_CLI_USER_ACCESS_TOKEN"] == "private-lark"
            assert "private-lark" not in str(sys.argv)
            assert json.loads(sys.argv[-1])["message"] == "quoted --format raw"
            print('{"code":0,"data":{}}')
            """,
            _FEISHU,
            argv=[*_FEISHU["argv"], "--params", raw],
        )
        self.assertEqual(result, {"ok": True, "payload": {"code": 0, "data": {}}})

    def test_invalid_commands_and_profiles_never_dispatch(self):
        for spec, argv in (
            (_DIDA, ["auth", "token"]),
            (_DIDA, ["project", "list", "--output=path"]),
            (_DIDA, ["task", "delete", "--", "../bad", "id"]),
            (_TMEET, ["auth", "login"]),
            (_TMEET, ["record", "access", "--action=download", "--format=json"]),
            (_TMEET, ["meeting", "list", "--format=csv"]),
            (_FEISHU, ["api", "GET", "/open-apis/../auth", *_FEISHU["argv"][3:]]),
            (_FEISHU, [*_FEISHU["argv"], "--as", "bot"]),
            (_FEISHU, [*_FEISHU["argv"], "--data", "@/tmp/input"]),
        ):
            with self.subTest(argv=argv):
                self.assertEqual(self.invoke("print('{}')", spec, argv=argv), _FAILED)
        for profile in (
            {},
            {**_PROFILE, "data/../other.enc": "e30="},
            {**_PROFILE, "data/master.key": "bad"},
        ):
            with self.subTest(profile=profile):
                self.assertEqual(
                    self.invoke(
                        "print('{}')", _TMEET, credentials={"profile": profile}
                    ),
                    _FAILED,
                )
        self.assertEqual(self.invoke("print('{}')", action="login"), _FAILED)

    def test_github_login_only_streams_the_user_code(self):
        result = self.invoke(
            r"""
            assert sys.argv[1:] == [
                "auth", "login", "--hostname", "github.com", "--web",
                "--git-protocol", "https", "--skip-ssh-key", "--insecure-storage",
            ]
            assert "GH_TOKEN" not in os.environ
            assert os.environ["GH_BROWSER"] == "/bin/true"
            config = Path(os.environ["GH_CONFIG_DIR"])
            assert config.parent == Path.home()
            print("private diagnostic", file=sys.stderr)
            print("! First copy your one-time code: A123-", end="", file=sys.stderr, flush=True)
            time.sleep(.02)
            print("XYZ4", file=sys.stderr, flush=True)
            print("First, copy your one-time code: ZZZZ-ZZZZ")
            (config / "hosts.yml").write_text(
                "github.com:\n    user: example\n    users:\n        example:\n"
                "            oauth_token: test_github_grant\n"
            )
            """,
            _GITHUB,
            credentials={},
            action="login",
        )
        self.assertEqual(result, {"ok": True, "access_token": "test_github_grant"})
        self.assertEqual(self.output.getvalue(), "CLI_LOGIN A123-XYZ4 CLI_END\n")
        self.assertFalse(self.prepare.call_args.args[2].exists())

    def test_github_rejects_invalid_or_incomplete_device_login(self):
        for prompt in ("ABCD-1234", "copy your one-time code: ABCD-1234X", _LOGIN_URL):
            result = self.invoke(
                f"print({prompt!r})", _GITHUB, credentials={}, action="login"
            )
            self.assertFalse(result["ok"])
        self.assertEqual(self.output.getvalue(), "")
        result = self.invoke(
            'print("First, copy your one-time code: A123-XYZ4")',
            _GITHUB,
            credentials={},
            action="login",
        )
        self.assertEqual(result, {**_FAILED, "started": True})

    def test_github_call_uses_the_isolated_environment_and_fixed_raw_fields(self):
        script = """
            assert os.environ["GH_TOKEN"] == "test_github_grant"
            assert os.environ["GH_HOST"] == "github.com"
            assert "test_github_grant" not in str(sys.argv)
            assert sys.argv[-1] == "body=@owner --help"
            print('{"number": 42}')
        """
        argv = [
            "api",
            "--method",
            "POST",
            "/repos/owner/repo/issues/42/comments",
            "--raw-field",
            "body=@owner --help",
        ]
        self.assertEqual(
            self.invoke(script, _GITHUB, argv=argv),
            {"ok": True, "payload": {"number": 42}},
        )
        for method, path, fields in (
            ("POST", "/repos/owner/repo/issues", ["--raw-field", "title=first"]),
            ("GET", "/repos/owner/repo/pulls/1", []),
            (
                "GET",
                "/user/repos",
                ["--raw-field", "page=1", "--raw-field", "per_page=10"],
            ),
            (
                "GET",
                "/repos/owner/.github/issues",
                [
                    "--raw-field",
                    "state=open",
                    "--raw-field",
                    "page=1",
                    "--raw-field",
                    "per_page=10",
                ],
            ),
        ):
            cli_job._validate_argv("github", ["api", "--method", method, path, *fields])
        for invalid in (
            ["auth", "login"],
            [*argv[:4], "--field", "body=@file"],
            [*argv, "--hostname", "other.invalid"],
            ["api", "--method", "GET", "/repos/owner/../issues/42"],
            ["api", "--method", "GET", "https://example.invalid"],
            ["api", "--method", "DELETE", "/repos/owner/repo"],
            [*argv[:3], "/repos/owner/repo/pulls/42/comments", *argv[4:]],
            [*argv[:3], "/repos/owner/repo/issues/42", *argv[4:]],
            [*argv[:3], "/repos/owner/repo/issues", "--raw-field", "title="],
            [
                "api",
                "--method",
                "GET",
                "/user/repos",
                "--raw-field",
                "page=1",
                "--raw-field",
                "per_page=101",
            ],
        ):
            with self.subTest(argv=invalid):
                self.assertEqual(
                    self.invoke("print('{}')", _GITHUB, argv=invalid), _FAILED
                )

    def test_github_errors_do_not_disclose_diagnostics(self):
        for status, message, expected in (
            (401, "Bad credentials", {"unauthorized": True}),
            (403, "API rate limit exceeded", {"failure": "rate_limit"}),
            (403, "Forbidden", {"failure": "permission"}),
            (422, "Validation failed", {"failure": "parameters"}),
            (500, "Internal Server Error", {"failure": "provider"}),
        ):
            result = self.invoke(
                f'print("gh: private {message} (HTTP {status})", file=sys.stderr)\nsys.exit(1)',
                _GITHUB,
            )
            self.assertEqual(
                result,
                {**_FAILED, "started": True, "provider_code": status, **expected},
            )
        result = self.invoke(
            "print(json.dumps({'value': os.environ['GH_TOKEN']}))", _GITHUB
        )
        self.assertEqual(
            result, {**_FAILED, "started": True, "failure": "invalid_response"}
        )
        self.assertEqual(self.output.getvalue(), "")

    def test_notion_polls_in_the_same_private_home_and_only_streams_matching_code(self):
        result = self.invoke(
            f"""
            assert os.environ['NOTION_KEYRING'] == '0'
            assert 'NOTION_API_TOKEN' not in os.environ
            home = Path(os.environ['NOTION_HOME'])
            if sys.argv[1:] == ['login', '--no-browser']:
                (home / 'pending').write_text('private')
                print({_NOTION_LOGIN!r})
            else:
                assert sys.argv[1:] == ['login', 'poll']
                assert (home / 'pending').read_text() == 'private'
                print('private workspace')
                (home / 'auth.json').write_text(json.dumps(dict(workspace='test_notion_grant')))
            """,
            _NOTION,
            credentials={},
            action="login",
        )
        self.assertEqual(result, {"ok": True, "access_token": "test_notion_grant"})
        self.assertEqual(self.output.getvalue(), "CLI_LOGIN ABC-DEF CLI_END\n")

    def test_notion_rejects_wrong_host_or_code_and_ambiguous_login(self):
        for prompt in (
            _NOTION_LOGIN.replace("app.notion.com", "app.notion.com.invalid"),
            _NOTION_LOGIN.replace("ABC-DEF", "XYZ-ABC", 1),
            _NOTION_LOGIN.replace("ABC-DEF", "ABC-DEF&extra=1"),
        ):
            result = self.invoke(
                f"print({prompt!r})", _NOTION, credentials={}, action="login"
            )
            self.assertFalse(result["ok"])
        self.assertEqual(self.output.getvalue(), "")
        result = self.invoke(
            f"""
            print({_NOTION_LOGIN!r})
            Path('auth.json').write_text(json.dumps(dict(a='private', b='other')))
            """,
            _NOTION,
            credentials={},
            action="login",
        )
        self.assertFalse(result["ok"])
        self.assertEqual(self.output.getvalue(), "CLI_LOGIN ABC-DEF CLI_END\n")

    def test_notion_invocation_and_errors_keep_credentials_private(self):
        result = self.invoke(
            """
            assert os.environ['NOTION_API_TOKEN'] == 'test_notion_grant'
            assert os.environ['NOTION_API_VERSION'] == '2025-09-03'
            assert 'test_notion_grant' not in str(sys.argv)
            print('{"results":[]}')
            """,
            _NOTION,
        )
        self.assertEqual(result, {"ok": True, "payload": {"results": []}})
        self.assertEqual(
            self.invoke("print('{}')", _NOTION, argv=["login", "poll"]), _FAILED
        )
        hint = "hint: Set NOTION_API_TOKEN, or run `ntn login` to reuse a saved workspace token."
        for error, expected in (
            (
                "failed: private\n  " + hint,
                {"unauthorized": True, "provider_code": 401},
            ),
            (
                "failed (403 Forbidden): private",
                {"failure": "permission", "provider_code": 403},
            ),
            (
                "failed (429 Too Many Requests): private",
                {"failure": "rate_limit", "provider_code": 429},
            ),
        ):
            message = "error: Public API request " + error
            result = self.invoke(
                f"print({message!r}, file=sys.stderr);sys.exit(1)", _NOTION
            )
            self.assertEqual(result, {**_FAILED, "started": True, **expected})
        self.assertEqual(self.output.getvalue(), "")

    def test_only_one_validated_tencent_login_url_is_streamed(self):
        result = self.invoke(
            f"""
            assert sys.argv[1:] == ["auth", "login", "--no-browser"]
            config = Path(os.environ["TMEET_CLI_CONFIG_DIR"])
            data = Path(os.environ["TMEET_CLI_DATA_DIR"])
            print("ignore private output")
            print("open {_LOGIN_URL}", file=sys.stderr, flush=True)
            print("{_LOGIN_URL}", file=sys.stderr)
            (config / "config.json").write_text("{{}}")
            (config / ".machine_id").write_bytes(b"machine")
            (data / "master.key").write_bytes(b"key")
            (data / "user.enc").write_bytes(b"data")
            (data / "logs.txt").write_text("ignored")
            """,
            _TMEET,
            credentials={},
            action="login",
            timeout=325000,
        )
        self.assertEqual(result, {"ok": True, "profile": _PROFILE})
        self.assertEqual(self.output.getvalue(), f"CLI_LOGIN {_LOGIN_URL} CLI_END\n")

    def test_login_rejects_invalid_url_or_missing_profile(self):
        for url in (_LOGIN_URL + "&other=bad", "https://example.org/?code=test"):
            result = self.invoke(f"print({url!r})", _TMEET, action="login")
            self.assertFalse(result["ok"])
        self.assertEqual(self.output.getvalue(), "")
        result = self.invoke(f"print({_LOGIN_URL!r})", _TMEET, action="login")
        self.assertEqual(result, {**_FAILED, "started": True})

    def test_refreshed_profile_is_separate_from_business_output(self):
        script = """
            token = Path(os.environ["TMEET_CLI_DATA_DIR"]) / "user.enc"
            assert token.stat().st_mode & 0o777 == 0o600
            assert token.read_bytes() == b"data"
            token.write_bytes(b"next")
            print('{"meetings":[]}')
        """
        updated = {**_PROFILE, "data/user.enc": base64.b64encode(b"next").decode()}
        self.assertEqual(
            self.invoke(script, _TMEET),
            {"ok": True, "profile": updated, "payload": {"meetings": []}},
        )
        self.assertEqual(
            self.invoke(script + "\n            sys.exit(1)", _TMEET),
            {**_FAILED, "started": True, "profile": updated},
        )

    def test_failed_calls_expose_only_explicit_authorization_evidence(self):
        for spec, diagnostic, expired in (
            (_DIDA, "HTTP 401", True),
            (_DIDA, "DIDA API 错误 401: expired", True),
            (_DIDA, "HTTP 500 request 401", False),
            (_FEISHU, "code: 99991663", True),
            (_TMEET, "error 200190303", True),
            (_TMEET, "not logged in", True),
        ):
            with self.subTest(diagnostic=diagnostic):
                result = self.invoke(
                    f"print('private {diagnostic}', file=sys.stderr); sys.exit(1)", spec
                )
                self.assertEqual(
                    result, {**_FAILED, "started": True, "unauthorized": expired}
                )
        self.assertTrue(
            self.invoke("""print('{"code":99991677}')""", _FEISHU)["unauthorized"]
        )
        self.assertEqual(self.output.getvalue(), "")

    def test_tencent_login_required_in_plain_stderr(self):
        for reason in ("user config is empty", "user identity expired"):
            with self.subTest(reason=reason):
                message = f"Error: {reason}, please use 'tmeet auth login'"
                result = self.invoke(
                    f"print({message!r}, file=sys.stderr); sys.exit(1)", _TMEET
                )
                self.assertEqual(
                    result, {**_FAILED, "started": True, "unauthorized": True}
                )
        self.assertEqual(
            self.invoke(
                "print(\"private: user identity expired, please use 'tmeet auth login'\", file=sys.stderr); sys.exit(1)",
                _TMEET,
            ),
            {**_FAILED, "started": True},
        )
        self.assertEqual(self.output.getvalue(), "")

    def test_tencent_business_errors_keep_only_numeric_codes(self):
        for detail, code in (
            ({"error_code": 500246, "new_error_code": 500246}, 500246),
            ({"error_code": 123, "new_error_code": 456}, 456),
            ({"error_code": 200190303}, 200190303),
            ({"error_code": True, "new_error_code": "private"}, None),
        ):
            with self.subTest(detail=detail):
                packet = json.dumps(
                    {"error_info": {**detail, "message": "private https://example.org"}}
                )
                diagnostic = (
                    f"Error: request failed, http status:400, business err: {packet}, "
                    "trace:private"
                )
                expected = {**_FAILED, "started": True}
                if code:
                    expected["provider_code"] = code
                if code == 200190303:
                    expected["unauthorized"] = True
                else:
                    expected["failure"] = "provider"
                self.assertEqual(
                    self.invoke(
                        f"print({diagnostic!r}, file=sys.stderr); sys.exit(1)", _TMEET
                    ),
                    expected,
                )
                self.assertEqual(self.invoke(f"print({packet!r})", _TMEET), expected)
        self.assertEqual(self.output.getvalue(), "")

    def test_invocation_errors_keep_only_category_and_numeric_provider_code(self):
        for detail, category, code in (
            ({"type": "authorization", "code": 99991672}, "permission", 99991672),
            ({"type": "api", "code": 99991679}, "permission", 99991679),
            ({"type": "api", "message": "99991677"}, "provider", None),
            (
                {"type": "api", "subtype": "invalid_parameters", "code": 99992402},
                "parameters",
                99992402,
            ),
            ({"type": "api", "subtype": "rate_limit"}, "rate_limit", None),
            ({"type": "network", "subtype": "dns"}, "network", None),
            ({"type": "network", "subtype": "timeout"}, "timeout", None),
            ({"type": "api", "code": 1061001}, "provider", 1061001),
            ({"type": "private", "code": "private"}, "provider", None),
            ({"type": [], "code": True}, "provider", None),
            ({"type": "api", "code": 1234567890}, "provider", None),
        ):
            with self.subTest(detail=detail):
                error = {"message": "private-lark", "hint": "private", **detail}
                script = f"print(json.dumps({{'ok': False, 'error': {error!r}}}), file=sys.stderr); sys.exit(4)"
                result = self.invoke(script, _FEISHU)
                expected = {**_FAILED, "started": True, "failure": category}
                if code:
                    expected["provider_code"] = code
                self.assertEqual(result, expected)
        self.assertEqual(
            self.invoke("""print('{"code":1061004,"msg":"private"}')""", _FEISHU),
            {
                **_FAILED,
                "started": True,
                "failure": "permission",
                "provider_code": 1061004,
            },
        )
        self.assertEqual(
            self.invoke("""print('{"code":99991677}')""", _FEISHU),
            {
                **_FAILED,
                "started": True,
                "unauthorized": True,
                "provider_code": 99991677,
            },
        )
        self.assertEqual(self.output.getvalue(), "")

    def test_secrets_invalid_json_output_storage_and_deadline_limits(self):
        for script, failure in (
            ("print('private-diagnostic')", "invalid_response"),
            ("""print('{"access_token":"hidden"}')""", "invalid_response"),
            ("""print('{"text":"private-dida"}')""", "invalid_response"),
            ("print('x' * 3000000)", "output_limit"),
            ("print('x' * 150000, file=sys.stderr)", None),
            ("Path('data').write_bytes(b'x' * 65536); print('{}')", None),
            ("print('i/o timeout', file=sys.stderr); sys.exit(1)", "timeout"),
            ("print('ECONNRESET', file=sys.stderr); sys.exit(1)", "network"),
        ):
            with (
                self.subTest(script=script),
                patch.object(cli_job, "_MAX_STORAGE", 32768),
            ):
                expected = {**_FAILED, "started": True}
                if failure:
                    expected["failure"] = failure
                self.assertEqual(self.invoke(script), expected)
        self.assertEqual(
            self.invoke("time.sleep(5)", timeout=250),
            {**_FAILED, "started": True, "failure": "timeout"},
        )
        self.assertEqual(self.output.getvalue(), "")
