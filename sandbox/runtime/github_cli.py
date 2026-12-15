"""GitHub.com device login and the fixed gh api commands allowed in a CLI guest."""

import re
import stat

import yaml

LOGIN = [
    "auth",
    "login",
    "--hostname",
    "github.com",
    "--web",
    "--git-protocol",
    "https",
    "--skip-ssh-key",
    "--insecure-storage",
]
USER_CODE = re.compile(rb"copy your one-time code: ([A-Z0-9]{4}-[A-Z0-9]{4})(?=\s)")


def configure(env, home):
    directory = home / "gh"
    directory.mkdir(mode=0o700)
    env.update(
        GH_CONFIG_DIR=str(directory),
        GH_HOST="github.com",
        GH_NO_UPDATE_NOTIFIER="1",
        GH_TELEMETRY="false",
        GH_BROWSER="/bin/true",
        GH_PROMPT_DISABLED="1",
    )


def login_result(home):
    # Only the current, single-use login guest has this directory. Do not
    # preserve git configuration, host aliases or unrelated account data.
    directory = home / "gh"
    path = directory / "hosts.yml"
    info = path.lstat()
    if (
        directory.is_symlink()
        or not stat.S_ISREG(info.st_mode)
        or info.st_nlink != 1
        or not 0 < info.st_size <= 65536
    ):
        raise ValueError
    host = yaml.safe_load(path.read_bytes())["github.com"]
    account = host.get("users", {}).get(host["user"], host)
    token = account.get("oauth_token") or host.get("oauth_token")
    if not isinstance(token, str) or not re.fullmatch(r"[A-Za-z0-9_.-]{1,8000}", token):
        raise ValueError
    return {"ok": True, "access_token": token}


_REPO_PATH = re.compile(
    r"/repos/[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?/"
    r"(?!\.{1,2}(?:/|$))[A-Za-z0-9_.-]{1,100}"
    r"(?:/(issues|pulls|commits|actions/runs|releases)"
    r"(?:/([1-9][0-9]{0,9})(/comments)?)?)?"
)


def validate(argv):
    # --raw-field never interprets a value beginning with @ as a file.
    if (
        len(argv) < 4
        or argv[:2] != ["api", "--method"]
        or argv[2] not in ("GET", "POST")
        or len(argv) % 2
        or any(flag != "--raw-field" for flag in argv[4::2])
    ):
        raise ValueError
    method, path = argv[2:4]
    fields = argv[5::2]
    if path == "/user/repos" and method == "GET":
        resource, number, comments = "repos", None, None
    else:
        match = _REPO_PATH.fullmatch(path)
        if not match:
            raise ValueError
        resource, number, comments = match.groups()
        if number and (resource not in ("issues", "pulls") or int(number) > 2147483647):
            raise ValueError
        if comments and resource != "issues":
            raise ValueError
    if method == "POST":
        if resource != "issues" or bool(number) != bool(comments):
            raise ValueError
        if not comments:
            if (
                not fields
                or not re.fullmatch(r"title=[^\r\n]{1,256}", fields[0])
                or not fields[0][6:].strip()
            ):
                raise ValueError
            fields = fields[1:]
            if not fields:
                return
        if (
            len(fields) != 1
            or not fields[0].startswith("body=")
            or not fields[0][5:].strip()
            or len(fields[0]) > 16005
        ):
            raise ValueError
        return
    if not resource or (number and not comments):
        if fields:
            raise ValueError
        return
    if resource in ("issues", "pulls") and not number:
        if not fields or fields[0] not in ("state=open", "state=closed", "state=all"):
            raise ValueError
        fields = fields[1:]
    if (
        len(fields) != 2
        or not re.fullmatch(r"page=(?:[1-9][0-9]{0,3}|10000)", fields[0])
        or not re.fullmatch(r"per_page=(?:[1-9][0-9]?|100)", fields[1])
    ):
        raise ValueError


def http_error(stderr):
    match = re.search(rb"\(HTTP ([45][0-9]{2})\)\s*$", stderr)
    if not match:
        return None
    code = int(match[1])
    if code == 401:
        return {"unauthorized": True, "provider_code": code}
    if code == 429 or (code == 403 and b"rate limit" in stderr.lower()):
        failure = "rate_limit"
    elif code == 403:
        failure = "permission"
    elif code in (400, 422):
        failure = "parameters"
    else:
        failure = "provider"
    return {"failure": failure, "provider_code": code}
