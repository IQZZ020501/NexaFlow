"""Bounded JSON request/response transport for an already selected guest."""

import asyncio
import base64
import json
from datetime import timedelta
from uuid import uuid4

from opensandbox.models import WriteEntry
from opensandbox.models.execd import ExecutionHandlers, RunCommandOpts

from app.adapters.execution.staging import prepare_package
from app.ports.execution import (
    ExecutionBusy,
    ExecutionError,
    ExecutionNotStarted,
    execution_scope,
)

MAX_REQUEST_BYTES = 8 * 1024 * 1024
_UNAVAILABLE = "OpenSandbox execution is unavailable or failed."


def encode_request(request):
    payload = json.dumps(request, ensure_ascii=False, allow_nan=False).encode()
    if len(payload) > MAX_REQUEST_BYTES:
        raise ExecutionNotStarted("Execution input exceeds 8 MiB.")
    return payload


async def run_request(
    store,
    sandbox,
    request,
    timeout_seconds,
    max_output_bytes,
    *,
    staged: set[str] | None = None,
    record=None,
    progress,
):
    job_request, entries, package_key = prepare_package(request, staged)
    command_mode = (
        "command" in request
        or "restore_files" in request
        or "restore_project_files" in request
    )
    protocol = (
        f"/tmp/nexaflow-protocol/{uuid4().hex}" if command_mode else "/tmp/nexaflow"
    )
    request_path, response_path = (
        f"{protocol}-request.json",
        f"{protocol}-response.json",
    )
    if record is not None and not await store.current(record, execution_scope.get()):
        raise ExecutionBusy("Run sandbox lease was lost.")
    scope = execution_scope.get()
    on_log = scope.on_log if scope and "command" in job_request else None
    on_login = (
        scope.on_cli_login
        if scope and job_request.get("integration_cli", {}).get("action") == "login"
        else None
    )
    if on_log:
        job_request = {**job_request, "command": {**job_request["command"], "stream": True}}
    payload = await asyncio.to_thread(encode_request, job_request)
    try:
        await sandbox.files.write_files(
            [
                WriteEntry(
                    path=request_path,
                    data=payload,
                    mode=400,
                    owner="root" if command_mode else "nexaflow",
                    group="root" if command_mode else "nexaflow",
                )
            ]
        )
        if entries:
            await sandbox.files.write_files(entries)
            if staged is not None and package_key is not None:
                staged.add(package_key)
    except Exception as exc:
        raise ExecutionNotStarted(_UNAVAILABLE) from exc
    count = 0
    login_output = ""

    async def bound_output(message):
        nonlocal count, login_output
        count += len(message.text.encode())
        if count > (32768 if on_log else 8192):
            raise ExecutionError("Execution command output exceeds its limit.")
        if on_login:
            login_output += message.text
            if " CLI_END" in login_output and login_output.startswith("CLI_LOGIN "):
                on_login(
                    login_output.partition(" CLI_END")[0].removeprefix("CLI_LOGIN ")
                )
                login_output = ""
        if on_log:
            for line in message.text.splitlines():
                if line.startswith("LOG ") and len(line) <= 964:
                    try:
                        tail = base64.b64decode(line[4:], validate=True)
                    except ValueError:
                        continue
                    await on_log(tail.decode("utf-8", errors="replace"))

    async with asyncio.timeout(timeout_seconds + 5):
        if record is not None and not await store.current(
            record, execution_scope.get()
        ):
            raise ExecutionBusy("Run sandbox lease was lost.")
        # From dispatch onward, losing the reply cannot prove nothing ran.
        progress.dispatched = True
        scope = execution_scope.get()
        private_import = (
            ("restore_files" in request or "restore_project_files" in request)
            and "command" not in request
            and "shell" not in request
        )
        if scope is not None and not private_import:
            scope.attempt.unconfirmed = True
        result = await sandbox.commands.run(
            f"/opt/nexaflow/.venv/bin/python -I /opt/nexaflow/job.py {request_path} {response_path}",
            opts=RunCommandOpts(
                timeout=timedelta(seconds=timeout_seconds),
                uid=0 if command_mode else 65532,
                gid=0 if command_mode else 65532,
            ),
            handlers=ExecutionHandlers(
                on_stdout=bound_output,
                on_stderr=bound_output,
                skip_accumulation=True,
            ),
        )
        if result.error or result.exit_code not in (None, 0):
            raise ExecutionError("OpenSandbox execution failed.")
        content = bytearray()
        stream = await sandbox.files.read_bytes_stream(response_path)
        async for chunk in stream:
            content.extend(chunk)
            if len(content) > max_output_bytes:
                raise ExecutionError("Execution output exceeds its limit.")
        try:
            value = json.loads(content)
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise ExecutionError("OpenSandbox returned an invalid response.") from exc
        if not isinstance(value, dict):
            raise ExecutionError("OpenSandbox returned an invalid response.")
        if scope is not None and not private_import:
            scope.attempt.unconfirmed = False
        return value
