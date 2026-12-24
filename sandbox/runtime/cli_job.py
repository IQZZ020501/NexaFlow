"""One isolated install, device login or business call in a dedicated CLI guest."""

import base64
import json
import math
import os
import re
import resource
import selectors
import signal
import stat
import subprocess
import tarfile
import tempfile
import time
from contextlib import suppress
from pathlib import Path
from urllib.parse import unquote

if __package__:
    from . import cli_install, github_cli, notion_cli, notion_commands
    from .process_limits import ProcessBudget
else:
    import cli_install
    import github_cli
    import notion_cli
    import notion_commands
    from process_limits import ProcessBudget


_LOGIN = re.compile(
    rb"https://meeting\.tencent\.com/marketplace/tencentmeeting-cli-auth\.html\?code="
    rb"[A-Za-z0-9_~+.=%-]{1,4096}(?=[\s\x1b])"
)
_LOGIN_COMMANDS = {
    "tencent_meeting": ["auth", "login", "--no-browser"],
    "github": github_cli.LOGIN,
    "notion": ["login", "--no-browser"],
}
_LOGIN_PROMPTS = {
    "tencent_meeting": _LOGIN,
    "github": github_cli.USER_CODE,
    "notion": notion_cli.USER_CODE,
}
_PROFILE_FILES = {"config/config.json", "config/.machine_id", "data/master.key"}
_MAX_PROFILE = 128 * 1024
_MAX_OUTPUT = 2 * 1024 * 1024
_MAX_DIAGNOSTIC = 128 * 1024
_MAX_STORAGE = 8 * 1024 * 1024

# The server maps each validated tool schema to a command. Keep the guest
# boundary restricted to business commands and their data options as well.
_DIDA = {
    "task": "get create update complete complete-batch delete move assign unassign completed filter search",
    "task comment": "list add delete",
    "project": "list get data members create update delete",
    "project column": "list create update",
    "project group": "list create update delete",
    "tag": "list create update rename delete",
    "focus": "get list create update delete",
    "habit": "get list create update checkin checkins",
    "habit section": "list",
    "calendar account": "list",
    "calendar event": "query",
    "countdown": "list",
    "preference": "get",
}
_DIDA_FLAGS = """
    account added adjust-time assignee begin color column-id column-name completed-cycles
    completed-time content desc due-date due-from due-to duration encouragement end end-date
    end-time estimated-duration estimated-pomo ex-dates from goal group-id habits icon-res id
    items kind label name new-name note op-time parent parent-id pause-duration priority project
    projects record-enable relation-type reminders repeat repeat-from scope section-id sort-order
    sort-type stamp start-date start-time status step style tag tags target-days target-start-date
    task task-id tasks time time-zone title to type unit value view-mode
"""
_TMEET = {
    "meeting": "list get list-ended search create update cancel invitees-list invitees-add invitees-remove invitees-replace",
    "record": "search access content",
    "contact": "search lookup-by-email lookup-by-phone",
    "report": "participants waiting-room-log participants-export job-result",
    "control": "call kick waiting-room",
    "minutes": "get search",
}
_TMEET_FLAGS = """
    allow-rejoin audio-watermark auto-asr auto-record-type department-name emails end file-type
    invitees job-id job-title join-type lang limit meeting-code meeting-id meeting-record-id
    meeting-type minute-id operate-type overview page-size page-token password phones pid pwd
    query query-field record-file-id recurring-type share-url short-summary show-all-sub start
    sub-meeting-id subject summary-points text timezone todos until-count until-date until-type
    username users waiting-room water-mark-type
"""


def _validate_argv(provider, argv):
    if (
        not isinstance(argv, list)
        or not 2 <= len(argv) <= 512
        or any(not isinstance(arg, str) or "\0" in arg for arg in argv)
        or sum(len(arg.encode()) for arg in argv) > 160 * 1024
    ):
        raise ValueError
    if provider == "github":
        github_cli.validate(argv)
        return
    if provider == "notion":
        notion_commands.validate(argv)
        return
    if provider == "feishu":
        if (
            argv[0] != "api"
            or argv[1] not in {"GET", "POST", "PUT", "PATCH", "DELETE"}
            or not re.fullmatch(r"/open-apis/[\w%./~-]+", argv[2])
            or any(
                unquote(part) in (".", "..")
                or re.search(r"[/\\?#%\x00-\x20]", unquote(part))
                for part in argv[2].split("/")[2:]
            )
            or argv[3:7] != ["--as", "user", "--format", "json"]
            or len(argv) not in (7, 9, 11)
            or argv[7::2] not in ([], ["--params"], ["--data"], ["--params", "--data"])
            or any(not isinstance(json.loads(value), dict) for value in argv[8::2])
        ):
            raise ValueError
        return
    dida = provider == "dida"
    groups = _DIDA if dida else _TMEET
    flags = set((_DIDA_FLAGS if dida else _TMEET_FLAGS).split())
    group, action, *options = argv
    if f"{group} {action}" in groups:
        group = f"{group} {action}"
        action = options.pop(0)
    if action not in groups[group].split():
        raise ValueError
    if dida and "--" in options:
        index = options.index("--")
        operands = options[index + 1 :]
        if not 1 <= len(operands) <= 3:
            raise ValueError
        if (group, action) != ("task", "search") and any(
            not re.fullmatch(r"[a-zA-Z0-9_-]{1,256}", item) for item in operands
        ):
            raise ValueError
        options = options[:index]
    if not dida and options.count("--format=json") != 1:
        raise ValueError
    for option in options:
        if dida and option in {
            "--json",
            "--closed",
            "--no-closed",
            "--all-day",
            "--no-all-day",
        }:
            continue
        if not dida and option in {
            "--format=json",
            "--action=address",
            "--action=minutes",
            "--action=todos",
            "--action=transcript",
            "--action=paragraphs",
            "--action=timeline",
        }:
            continue
        key, separator, _ = option.partition("=")
        if not separator or not key.startswith("--") or key[2:] not in flags:
            raise ValueError


def _profile_name(name):
    return name in _PROFILE_FILES or re.fullmatch(
        r"data/[A-Za-z0-9_.-]{1,128}\.enc", name
    )


def _check_profile(profile):
    if (
        not isinstance(profile, dict)
        or not 4 <= len(profile) <= 16
        or not _PROFILE_FILES.issubset(profile)
        or not all(_profile_name(name) for name in profile)
        or sum(map(len, profile.values())) > _MAX_PROFILE
    ):
        raise ValueError


def _write(path, data):
    with path.open("xb") as stream:
        path.chmod(0o600)
        stream.write(data)


def _read_profile(home):
    profile = {}
    for folder in ("config", "data"):
        directory = home / folder
        if directory.is_symlink():
            raise ValueError
        for path in directory.iterdir():
            name = f"{folder}/{path.name}"
            if not _profile_name(name):
                continue
            info = path.lstat()
            if (
                not stat.S_ISREG(info.st_mode)
                or info.st_nlink != 1
                or not 0 < info.st_size <= _MAX_PROFILE
                or len(profile) >= 16
            ):
                raise ValueError
            data = path.read_bytes()
            if name == "config/config.json" and not isinstance(json.loads(data), dict):
                raise ValueError
            profile[name] = base64.b64encode(data).decode()
    _check_profile(profile)
    return profile


def _environment(provider, home, credentials, login):
    env = {
        "PATH": "/usr/local/bin:/usr/bin:/bin",
        "HOME": str(home),
        "TMPDIR": str(home),
        "LANG": "C.UTF-8",
        "TZ": "Asia/Shanghai",
        "NO_COLOR": "1",
    }
    if provider == "tencent_meeting":
        for folder in ("config", "data"):
            (home / folder).mkdir(mode=0o700)
            env[f"TMEET_CLI_{folder.upper()}_DIR"] = str(home / folder)
        if not login:
            profile = credentials["profile"]
            _check_profile(profile)
            for name, value in profile.items():
                _write(home / name, base64.b64decode(value, validate=True))
            _read_profile(home)
        return env
    if provider == "github":
        github_cli.configure(env, home)
    elif provider == "notion":
        notion_cli.configure(env, home)
    if login:
        return env
    token = credentials["access_token"]
    if (
        not isinstance(token, str)
        or not token
        or len(token) > 65536
        or re.search(r"\s|\0", token)
    ):
        raise ValueError
    if provider == "github":
        env["GH_TOKEN"] = token
    elif provider == "notion":
        env["NOTION_API_TOKEN"] = token
    elif provider == "dida":
        directory = home / ".config" / "dida-cli"
        directory.mkdir(parents=True, mode=0o700)
        _write(directory / "config.json", json.dumps({"access_token": token}).encode())
    elif provider == "feishu" and credentials["brand"] in ("feishu", "lark"):
        env.update(
            LARKSUITE_CLI_USER_ACCESS_TOKEN=token,
            LARKSUITE_CLI_APP_ID=credentials["client_id"],
            LARKSUITE_CLI_BRAND=credentials["brand"],
            LARKSUITE_CLI_STRICT_MODE="user",
        )
    else:
        raise ValueError
    return env


def _limits(seconds, tasks):
    resource.setrlimit(resource.RLIMIT_CPU, (seconds, seconds + 1))
    resource.setrlimit(resource.RLIMIT_FSIZE, (_MAX_STORAGE,) * 2)
    resource.setrlimit(resource.RLIMIT_NOFILE, (64,) * 2)
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    tasks.apply_in_child()


def _check_storage(home):
    total = 0
    for count, path in enumerate(home.rglob("*"), 1):
        total += path.lstat().st_size
        if total > _MAX_STORAGE or count > 256:
            raise ValueError


class _OutputLimit(ValueError):
    pass


def _collect(process, deadline, login_provider, home, tasks):
    stdout, stderr = bytearray(), bytearray()
    sent = False
    next_check = 0
    with selectors.DefaultSelector() as selector:
        selector.register(process.stdout, selectors.EVENT_READ, stdout)
        selector.register(process.stderr, selectors.EVENT_READ, stderr)
        while selector.get_map() or process.poll() is None:
            now = time.monotonic()
            if now >= deadline or tasks.exceeded():
                raise TimeoutError
            if now >= next_check:
                _check_storage(home)
                next_check = now + 0.25
            for key, _ in selector.select(timeout=min(0.1, deadline - now)):
                data = os.read(key.fd, 65536)
                if not data:
                    selector.unregister(key.fileobj)
                key.data.extend(data)
                if len(stderr) > _MAX_DIAGNOSTIC:
                    raise ValueError
                if len(stdout) > (_MAX_DIAGNOSTIC if login_provider else _MAX_OUTPUT):
                    raise _OutputLimit
                if login_provider and not sent:
                    pattern = _LOGIN_PROMPTS[login_provider]
                    match = pattern.search(key.data if data else key.data + b"\n")
                    if match:
                        prompt = match[1] if match.lastindex else match[0]
                        print(
                            "CLI_LOGIN " + prompt.decode("ascii") + " CLI_END",
                            flush=True,
                        )
                        sent = True
    _check_storage(home)
    if login_provider and not sent:
        raise ValueError
    return bytes(stdout), bytes(stderr)


def _unauthorized(provider, diagnostic):
    if provider == "github":
        # Only gh's HTTP status identifies an expired credential.
        return False
    if provider == "dida":
        return "DIDA API 错误 401:".encode() in diagnostic or bool(
            re.search(
                rb"\b(?:HTTP(?:/\d\.\d)?|status(?: code)?|Request failed)[: ]+401\b",
                diagnostic,
                re.IGNORECASE,
            )
        )
    if provider == "feishu":
        return bool(re.search(rb"\b(?:99991663|99991668|99991677)\b", diagnostic))
    return bool(
        re.search(rb"\b(?:190303|200190303|not logged in)\b", diagnostic, re.IGNORECASE)
        or "未登录".encode() in diagnostic
    )


def _invocation_error(provider, stdout, stderr):
    if provider == "notion":
        return notion_cli.http_error(stderr)
    if provider == "github":
        error = github_cli.http_error(stderr)
        if error:
            return error
    if provider == "tencent_meeting":
        # tmeet 1.1.5 prints plain login errors and wraps the API error JSON
        # in a status line on stderr even with --format=json.
        if stderr.strip() in (
            b"Error: user config is empty, please use 'tmeet auth login'",
            b"Error: user identity expired, please use 'tmeet auth login'",
        ):
            return {"unauthorized": True}
        if b"request failed, http status:" in stderr:
            _, marker, body = stderr.partition(b", business err: ")
            if marker:
                stderr = body.rsplit(b", trace:", 1)[0]
    # lark-cli 1.0.101 writes a typed error envelope to stderr. Raw API
    # errors can instead arrive on stdout, even with a zero exit status.
    # Never propagate free text, troubleshooting URLs or arbitrary fields.
    for stream in (stderr, stdout):
        if not stream:
            continue
        try:
            value = json.loads(stream)
        except (ValueError, RecursionError):
            continue
        if not isinstance(value, dict):
            continue
        detail = value.get("error") or value.get("error_info")
        if not detail and not value.get("code") and value.get("ok") is not False:
            continue
        if not isinstance(detail, dict):
            detail = {}
        code = detail.get("code") or value.get("code")
        if provider == "tencent_meeting":
            code = detail.get("new_error_code") or detail.get("error_code") or code
        kind, subtype = detail.get("type"), detail.get("subtype")
        result = {}
        if type(code) is int and 0 < code < 1_000_000_000:
            result["provider_code"] = code
        else:
            code = None
        if provider == "feishu":
            if code in (99991663, 99991668, 99991677):
                return {**result, "unauthorized": True}
            if kind == "authorization" or code in (
                1061004,
                99991672,
                99991676,
                99991679,
            ):
                return {**result, "failure": "permission"}
            if (
                kind == "validation"
                or subtype == "invalid_parameters"
                or code in (1061002, 1064001, 99992402)
            ):
                return {**result, "failure": "parameters"}
            if subtype == "rate_limit" or code == 99991400:
                return {**result, "failure": "rate_limit"}
            if kind == "network":
                return {
                    **result,
                    "failure": "timeout" if subtype == "timeout" else "network",
                }
        elif provider == "tencent_meeting" and code is not None:
            if code in (190303, 200190303):
                return {**result, "unauthorized": True}
        elif _unauthorized(provider, stream):
            return {**result, "unauthorized": True}
        return {**result, "failure": "provider"}
    diagnostic = stderr + b"\n" + stdout
    if _unauthorized(provider, diagnostic):
        return {"unauthorized": True}
    if re.search(
        rb"\b(?:ETIMEDOUT|context deadline exceeded|i/o timeout)\b", diagnostic
    ):
        return {"failure": "timeout"}
    if re.search(
        rb"\b(?:ENOTFOUND|ECONNREFUSED|ECONNRESET|no such host|connection refused)\b",
        diagnostic,
    ):
        return {"failure": "network"}
    return {}


def _payload(stdout, mode, credentials):
    if mode == "empty":
        return {}
    payload = json.loads(stdout)
    if not isinstance(payload, (dict, list)):
        raise TypeError
    if mode == "batch" and (
        not isinstance(payload, dict)
        or set(payload) != {"completed", "failed"}
        or not all(
            isinstance(ids, list) and all(isinstance(item, str) for item in ids)
            for ids in payload.values()
        )
    ):
        raise ValueError
    text = json.dumps(payload, ensure_ascii=False, allow_nan=False)
    token = credentials.get("access_token")
    if len(text.encode()) > _MAX_OUTPUT:
        raise _OutputLimit
    if (token and token in text) or re.search(
        r'"(?:access_?token|refresh_?token|client_?secret|authorization)"\s*:',
        text,
        re.IGNORECASE,
    ):
        raise ValueError
    return payload


def _run(argv, home, env, deadline, tasks, failed, login_provider=None):
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise TimeoutError
    with subprocess.Popen(
        argv,
        cwd=home,
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        start_new_session=True,
        umask=0o077,
        preexec_fn=lambda: _limits(math.ceil(remaining), tasks),  # noqa: PLW1509 - single-threaded guest
    ) as process:
        failed["started"] = True
        try:
            stdout, stderr = _collect(process, deadline, login_provider, home, tasks)
        finally:
            with suppress(ProcessLookupError):
                os.killpg(process.pid, signal.SIGKILL)
            process.wait(timeout=2)
    return process.returncode, stdout, stderr


def execute(request, seconds):
    """Only a validated platform login prompt may stream outside the private result."""
    failed = {"ok": False, "started": False, "unauthorized": False}
    try:
        provider, action = request["provider"], request["action"]
        login = action == "login"
        if action not in {"install", "invoke", "login"} or (
            login and provider not in _LOGIN_COMMANDS
        ):
            raise ValueError
        if not 0.1 <= seconds <= (330 if login else 120):
            raise ValueError
        seconds = min(seconds, 300)
        deadline = time.monotonic() + seconds
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            try:
                prefix, digest = cli_install.prepare(
                    provider,
                    request["version"],
                    root,
                    install=action == "install",
                    digest=request.get("digest"),
                )
            except cli_install.DownloadError:
                if action == "install":
                    failed["install_error"] = "download"
                return failed
            except (
                ValueError,
                tarfile.TarError,
                subprocess.CalledProcessError,
                subprocess.TimeoutExpired,
            ) as exc:
                # npm ci uses the same exit code for network and integrity errors.
                if action == "install" and (
                    not isinstance(exc, subprocess.SubprocessError)
                    or "--help" in exc.cmd
                ):
                    failed["install_error"] = "verification"
                return failed
            if action == "install":
                return {"ok": True, "digest": digest, "arch": cli_install._arch()}
            mode = request.get("output", "json")
            if mode not in ("json", "batch", "empty") or (
                provider != "dida" and mode != "json"
            ):
                raise ValueError
            if login:
                argv = _LOGIN_COMMANDS[provider]
            else:
                argv = request["argv"]
                _validate_argv(provider, argv)
            home = root / "home"
            home.mkdir(mode=0o700)
            credentials = request.get("credentials", {})
            env = _environment(provider, home, credentials, login)
            tasks = ProcessBudget(64)
            code, stdout, stderr = _run(
                [*prefix, *argv],
                home,
                env,
                deadline,
                tasks,
                failed,
                provider if login else None,
            )
            if code and not login:
                failed.update(_invocation_error(provider, stdout, stderr))
            response = {"ok": True}
            if provider == "tencent_meeting" and not login:
                profile = _read_profile(home)
                if profile != credentials["profile"]:
                    response["profile"] = failed["profile"] = profile
            if code and not (mode == "batch" and code == 1):
                return failed
            if login:
                if provider == "github":
                    return github_cli.login_result(home)
                if provider == "notion":
                    # Poll in the original private home, under the same deadline.
                    code, _, _ = _run(
                        [*prefix, "login", "poll"], home, env, deadline, tasks, failed
                    )
                    if code:
                        return failed
                    return notion_cli.login_result(home)
                return {"ok": True, "profile": _read_profile(home)}
            try:
                payload = _payload(stdout, mode, credentials)
            except _OutputLimit:
                raise
            except (ValueError, TypeError, RecursionError):
                failed.setdefault("failure", "invalid_response")
                return failed
            if (
                isinstance(payload, dict)
                and provider != "dida"
                and (
                    payload.get("error")
                    or payload.get("error_info")
                    or payload.get("code", 0) != 0
                    or payload.get("ok") is False
                )
            ):
                failed.update(_invocation_error(provider, stdout, b""))
                return failed
            response["payload"] = payload
            return response
    except _OutputLimit:
        return {**failed, "failure": "output_limit"}
    except TimeoutError:
        return {**failed, "failure": "timeout"}
    except Exception:  # noqa: BLE001 - never pass CLI errors across the guest boundary
        # Raw provider errors and exceptions can contain private authorization data.
        return failed
