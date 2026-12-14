"""Build a single, fixed GitHub CLI request for each authorized operation."""

import re

from app.ports.integrations import IntegrationProviderError

_REPO = re.compile(
    r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?/(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}"
)
_PATHS = {
    "list_repos": "/user/repos",
    "get_repo": "/repos/{repo}",
    "list_issues": "/repos/{repo}/issues",
    "get_issue": "/repos/{repo}/issues/{number}",
    "list_pulls": "/repos/{repo}/pulls",
    "get_pull": "/repos/{repo}/pulls/{number}",
    "list_commits": "/repos/{repo}/commits",
    "list_runs": "/repos/{repo}/actions/runs",
    "list_releases": "/repos/{repo}/releases",
    "list_comments": "/repos/{repo}/issues/{number}/comments",
    "create_issue": "/repos/{repo}/issues",
    "add_comment": "/repos/{repo}/issues/{number}/comments",
}


def _integer(value, maximum):
    if type(value) is not int or not 1 <= value <= maximum:
        raise ValueError
    return value


def _text(value, maximum):
    if (
        not isinstance(value, str)
        or len(value) > maximum
        or not value.strip()
        or "\0" in value
    ):
        raise ValueError
    value.encode("utf-8")
    return value


def commands(operation: str, arguments: dict) -> list[list[str]]:
    if operation not in _PATHS:
        raise IntegrationProviderError("Unsupported integration operation.")
    try:
        if not isinstance(arguments, dict):
            raise ValueError
        values = arguments.copy()
        path = _PATHS[operation]
        if "{repo}" in path:
            repo = values.pop("repo")
            if not _REPO.fullmatch(repo):
                raise ValueError
            path = path.replace("{repo}", repo)
        if "{number}" in path:
            number = _integer(values.pop("number"), 2147483647)
            path = path.replace("{number}", str(number))

        fields = {}
        method = "GET"
        if operation.startswith("list_"):
            if operation in ("list_issues", "list_pulls"):
                state = values.pop("state", "open")
                if state not in ("open", "closed", "all"):
                    raise ValueError
                fields["state"] = state
            fields["page"] = _integer(values.pop("page", 1), 10000)
            fields["per_page"] = _integer(values.pop("per_page", 10), 100)
        elif operation in ("create_issue", "add_comment"):
            method = "POST"
            if operation == "create_issue":
                title = _text(values.pop("title"), 256)
                if "\r" in title or "\n" in title:
                    raise ValueError
                fields["title"] = title
            if operation == "add_comment" or "body" in values:
                fields["body"] = _text(values.pop("body"), 16000)
        if values:
            raise ValueError
    except (KeyError, TypeError, ValueError) as exc:
        raise IntegrationProviderError(
            "Invalid integration operation arguments."
        ) from exc

    # Explicit GET prevents gh from switching to POST for query fields.
    # --raw-field keeps Markdown literal, including @mentions and braces.
    argv = ["api", "--method", method, path]
    for name, value in fields.items():
        argv.extend(["--raw-field", f"{name}={value}"])
    return [argv]
