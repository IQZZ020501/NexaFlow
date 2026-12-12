"""Map a validated Feishu operation to a user-only lark-cli invocation."""

import json

from app.adapters.integrations.feishu import prepare_request


def prepare(operation: str, arguments: dict, request_id: str) -> dict | list[str]:
    prepared = prepare_request(operation, arguments, request_id)
    if isinstance(prepared, dict):
        return prepared
    definition, path, query, body = prepared
    argv = ["api", definition["method"], path, "--as", "user", "--format", "json"]
    for flag, value in (("--params", query), ("--data", body)):
        if value:
            argv.extend(
                [flag, json.dumps(value, ensure_ascii=False, separators=(",", ":"))]
            )
    return argv
