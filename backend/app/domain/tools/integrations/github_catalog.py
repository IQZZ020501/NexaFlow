"""Personal GitHub tools backed by a fixed subset of the official gh CLI."""


def _operation(name, description, properties, required=("repo",), *, write=False):
    return {
        "name": name,
        "description": description,
        "write": write,
        "input_schema": {
            "type": "object",
            "properties": properties,
            "required": list(required),
            "additionalProperties": False,
        },
    }


_REPO = {
    "repo": {
        "type": "string",
        "description": "GitHub owner/name, as returned in full_name by list_repos.",
        "maxLength": 140,
        "pattern": (
            r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?/"
            r"(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}(?![\s\S])"
        ),
    },
}
_ITEM = {
    **_REPO,
    "number": {
        "type": "integer",
        "minimum": 1,
        "maximum": 2147483647,
        "description": "Repository issue or pull request number, not the global ID.",
    },
}
_PAGE = {
    "page": {"type": "integer", "minimum": 1, "maximum": 10000, "default": 1},
    "per_page": {"type": "integer", "minimum": 1, "maximum": 100, "default": 10},
}
_FILTER = {
    **_REPO,
    "state": {"type": "string", "enum": ["open", "closed", "all"], "default": "open"},
    **_PAGE,
}
_BODY = {
    "type": "string",
    "minLength": 1,
    "maxLength": 16000,
    "pattern": r"\S",
    "not": {"pattern": r"\u0000"},
}

GITHUB_OPERATIONS = [
    _operation(
        "list_repos",
        "List repositories accessible to the signed-in GitHub user.",
        _PAGE,
        (),
    ),
    _operation(
        "get_repo", "Get GitHub repository metadata and its default branch.", _REPO
    ),
    _operation(
        "list_issues",
        "List GitHub issues. Results with a pull_request field are pull requests.",
        _FILTER,
    ),
    _operation("get_issue", "Read an issue by number.", _ITEM, ("repo", "number")),
    _operation("list_pulls", "List pull requests by state.", _FILTER),
    _operation(
        "get_pull",
        "Read a pull request by number, including merge status.",
        _ITEM,
        ("repo", "number"),
    ),
    _operation(
        "list_commits", "List commits on the default branch.", {**_REPO, **_PAGE}
    ),
    _operation(
        "list_runs",
        "List GitHub Actions workflow runs, their status and conclusions.",
        {**_REPO, **_PAGE},
    ),
    _operation(
        "list_releases",
        "List GitHub releases and their release notes.",
        {**_REPO, **_PAGE},
    ),
    _operation(
        "list_comments",
        "Read conversation comments on an issue or pull request, excluding inline reviews.",
        {**_ITEM, **_PAGE},
        ("repo", "number"),
    ),
    _operation(
        "create_issue",
        "Create an issue in the specified repository with a title and optional Markdown body.",
        {
            **_REPO,
            "title": {
                "type": "string",
                "minLength": 1,
                "maxLength": 256,
                "pattern": r"\S",
                "not": {"pattern": r"[\r\n\u0000]"},
            },
            "body": _BODY,
        },
        ("repo", "title"),
        write=True,
    ),
    _operation(
        "add_comment",
        "Post a Markdown conversation comment on an issue or pull request.",
        {**_ITEM, "body": _BODY},
        ("repo", "number", "body"),
        write=True,
    ),
]
