"""Stage authenticated, account-independent CLI bundles in disposable guests."""

import asyncio
from datetime import timedelta
from hashlib import sha256

from cryptography.fernet import InvalidToken
from opensandbox.models import WriteEntry
from opensandbox.models.execd import ExecutionHandlers, RunCommandOpts

from app.infra.security.keyring import application_secret_key
from app.infra.security.secrets import decrypt_secret, encrypt_secret
from app.infra.storage.object_storage import (
    ObjectStorageError,
    ObjectTooLargeError,
    create_object_storage,
)
from app.ports.execution import ExecutionError, ExecutionNotStarted
from app.ports.integrations import (
    CLI_INSTALL_FAILED,
    CLI_UNAVAILABLE,
    CLI_VERSIONS,
    report_install_stage,
)

_ARCHES = {"x86_64": "amd64", "amd64": "amd64", "aarch64": "arm64", "arm64": "arm64"}
_ARCHIVE = "/tmp/nexaflow-cli.tar.gz"
_MAX_BYTES = 40 * 1024 * 1024


async def _architecture(sandbox):
    # The worker and the selected execution host may use different architectures.
    output = ""

    async def collect(message):
        nonlocal output
        if len(output) + len(message.text) > 64:
            raise ExecutionNotStarted(CLI_UNAVAILABLE)
        output += message.text

    async def reject_stderr(message):
        raise ExecutionNotStarted(CLI_UNAVAILABLE)

    async with asyncio.timeout(5):
        result = await sandbox.commands.run(
            "/usr/bin/uname -m",
            opts=RunCommandOpts(timeout=timedelta(seconds=4), uid=65532, gid=65532),
            handlers=ExecutionHandlers(
                on_stdout=collect, on_stderr=reject_stderr, skip_accumulation=True
            ),
        )
    arch = _ARCHES.get(output.strip().lower())
    if not arch or result.error or result.exit_code not in (None, 0):
        raise ExecutionNotStarted(CLI_UNAVAILABLE)
    return arch


def _lookup(settings, key):
    storage = create_object_storage(settings.knowledge_storage_dir, settings=settings)
    secret = application_secret_key(settings)
    try:
        manifest = storage.read_bytes(f"{key}/manifest.enc", 1024)
        # The signed value includes the entire namespace. A valid manifest
        # copied from a different version, provider or platform cannot match.
        prefix, _, digest = decrypt_secret(manifest.decode(), secret).rpartition("/")
        if (
            prefix == key
            and len(digest) == 64
            and all(c in "0123456789abcdef" for c in digest)
        ):
            data = storage.read_bytes(f"{key}/{digest}.tar.gz", _MAX_BYTES)
            if data and sha256(data).hexdigest() == digest:
                return storage, (digest, data)
    except (FileNotFoundError, InvalidToken, UnicodeDecodeError, ObjectTooLargeError):
        pass
    return storage, None


def _publish(settings, storage, key, expected, content):
    digest = sha256(content).hexdigest()
    if not content or digest != expected:
        raise ExecutionError(CLI_INSTALL_FAILED)
    # Publish the pointer last. No credentials, login state or job response
    # enter either the content-addressed archive or its authenticated pointer.
    manifest = encrypt_secret(f"{key}/{digest}", application_secret_key(settings))
    storage.put_bytes(f"{key}/{digest}.tar.gz", bytes(content))
    storage.put_bytes(f"{key}/manifest.enc", manifest.encode())


async def run_cached(settings, sandbox, job: dict, send) -> dict:
    """Only an explicit, credential-free install may populate the shared cache."""
    try:
        provider, version, action = job["provider"], job["version"], job["action"]
        if (
            CLI_VERSIONS[provider] != version
            or action not in ("install", "login", "invoke")
            or "credentials" in job
            or "digest" in job
            or (action == "install" and set(job) != {"provider", "version", "action"})
        ):
            raise ExecutionNotStarted(CLI_UNAVAILABLE)
        if action == "install":
            report_install_stage("cache")
        elif action == "login":
            report_install_stage("authorization")
        arch = await _architecture(sandbox)
        key = f"integration-cli/v1/{provider}/{version}/linux-{arch}"
        try:
            storage, cached = await asyncio.to_thread(_lookup, settings, key)
        except (OSError, ObjectStorageError):
            if action == "install":
                return {"ok": False, "install_error": "cache"}
            raise
        if cached is not None:
            if action == "install":
                report_install_stage("verify")
            digest, data = cached
            await sandbox.files.write_files(
                [
                    WriteEntry(
                        path=_ARCHIVE,
                        data=data,
                        mode=400,
                        owner="nexaflow",
                        group="nexaflow",
                    )
                ]
            )
            job = {**job, "digest": digest}
        elif action != "install":
            raise ExecutionNotStarted(CLI_UNAVAILABLE)
        else:
            report_install_stage("download")
    except ExecutionNotStarted:
        raise
    except Exception as exc:
        raise ExecutionNotStarted(CLI_UNAVAILABLE) from exc

    # Do not translate failures after dispatch to "not started".
    response = await send(job)
    if action == "install" and cached is None and response.get("ok") is True:
        report_install_stage("save")
        if response.get("arch") != arch:
            raise ExecutionError(CLI_INSTALL_FAILED)
        content = bytearray()
        stream = await sandbox.files.read_bytes_stream(_ARCHIVE)
        async for chunk in stream:
            if len(content) + len(chunk) > _MAX_BYTES:
                raise ExecutionError(CLI_INSTALL_FAILED)
            content.extend(chunk)
        try:
            await asyncio.to_thread(
                _publish, settings, storage, key, response.get("digest"), content
            )
        except (OSError, ObjectStorageError):
            return {"ok": False, "install_error": "cache"}
    return response
