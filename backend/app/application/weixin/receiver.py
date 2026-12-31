"""Consume one leased iLink update, Run transition or outbound message at a time."""

import asyncio
import hashlib
import re
from io import BytesIO

from fastapi import HTTPException, UploadFile

from app.application import agents
from app.application.artifacts.service import get_generated_artifact
from app.application.weixin.binding import check_hosts, disconnect, published
from app.domain.agents.models import AGENT_RUN_ACTIVE_STATUSES
from app.domain.artifacts.services import MAX_ARTIFACT_BYTES
from app.domain.tools.integrations.service import seal, unseal, utc
from app.domain.tools.integrations.weixin import message_content, receive
from app.entities.defaults import utc_now
from app.infra.db.repositories.agents import repository as runs
from app.infra.db.repositories.tools import integrations, weixin
from app.infra.db.session import get_session_factory
from app.ports import weixin as api

_ARTIFACT = re.compile(
    r"(?:https?://[^/\s()]+)?/api/v1/artifacts/([a-zA-Z0-9_.-]+)(?:/content)?"
)
_WAIT = "请在 NexaFlow 网页打开这次对话，完成审批或补充信息。处理完后我会在微信回复。"
_UNSUPPORTED = "请发送文字、带转写的语音、图片或文件。文字最多 4000 字，附件最多 8 个，每个不超过 5 MiB。"
_FAILED = "这次任务未完成，请在 NexaFlow 网页中查看详情。"
_UPDATED = "Agent 已更新，上一条消息不会自动重试。请在 NexaFlow 网页查看处理记录。"


class StaleChannel(Exception):
    pass


async def _access(db, channel, state):
    if not await weixin.current(db, channel):
        raise StaleChannel
    connection = await integrations.connection_by_id(db, channel.connection_id)
    if (
        not connection
        or connection.provider != "weixin"
        or connection.status != "connected"
    ):
        raise StaleChannel
    context = await published(db, connection, channel.agent_id)
    await check_hosts(db, state["host"])
    return connection, context


async def _save(db, channel, state, settings, *, delay=None):
    channel.state_ciphertext = seal(state, settings)
    if not await weixin.checkpoint(db, channel, delay=delay):
        raise StaleChannel
    await db.commit()


async def _start(db, channel, state, settings, client, connection, context):
    entry = state["inbox"][0]
    request_id = hashlib.sha256(f"{channel.id}:{entry['id']}".encode()).hexdigest()
    try:
        # A crash between Run commit and checkpoint must not repeat the upload or Run.
        old = await runs.get_agent_run_by_request(
            db,
            connection.workspace_id,
            channel.agent_id,
            "public",
            connection.user_id,
            request_id,
        )
        if old:
            if old.application_snapshot.get("weixin_channel_id") != channel.id:
                raise StaleChannel
            run = old
            entry["version"] = old.agent_publication_version_id
        else:
            goal, files = message_content(entry["items"])
            ids = []
            if files:
                await db.commit()
                uploads = []
                for item in files:
                    filename, content = await client.download(item, MAX_ARTIFACT_BYTES)
                    uploads.append(
                        UploadFile(
                            BytesIO(content), filename=filename, size=len(content)
                        )
                    )
                connection, context = await _access(db, channel, state)
                uploaded = await agents.upload_public_agent_files(
                    db, context, connection.user_id, uploads, settings
                )
                ids = [file.id for file in uploaded]
            if not await weixin.current(db, channel, lock=True):
                raise StaleChannel
            run = await agents.create_external_agent_run(
                db,
                context,
                "public",
                connection.user_id,
                goal,
                settings,
                conversation_id="wx:" + channel.id.replace("-", ""),
                file_ids=ids,
                request_id=request_id,
                use_memory=False,
                weixin_channel_id=channel.id,
            )
            entry["version"] = context.agent.current_published_version_id
        entry["run"] = run.id
    except api.LoginExpired:
        raise
    except (ValueError, api.ChannelError):
        await db.rollback()
        entry["reply"] = [{"text": _UNSUPPORTED}]
    except HTTPException as exc:
        await db.rollback()
        if exc.status_code in (403, 404, 409):
            # A concurrent publication can win the Agent lock during Run creation.
            _, current = await _access(db, channel, state)
            if (
                current.agent.current_published_version_id
                != context.agent.current_published_version_id
            ):
                return
        entry["reply"] = [
            {"text": _UNSUPPORTED if exc.status_code in (413, 422) else _FAILED}
        ]
    entry.pop("items", None)


async def _retire_superseded_run(db, channel, entry, connection):
    # A stale Run cannot resume under the new version. Release the conversation
    # without replaying its input, cached answers or pending approval prompts.
    if not await weixin.current(db, channel, lock=True):
        raise StaleChannel
    run = await runs.get_agent_run_by_id(db, entry["run"])
    if run and run.application_snapshot.get("weixin_channel_id") != channel.id:
        raise StaleChannel
    if run and run.status in AGENT_RUN_ACTIVE_STATUSES:
        try:
            await agents.cancel_external_agent_run(
                db, channel.agent_id, run.id, "public", connection.user_id
            )
        except HTTPException as exc:
            if exc.status_code != 409:  # The worker may have finished first.
                raise
    entry.pop("run")
    entry["reply"] = [{"text": _UPDATED}]


async def _result(db, channel, state, settings, connection):
    entry = state["inbox"][0]
    progress = await runs.get_agent_run_poll_state(db, entry["run"])
    if not progress:
        entry["reply"] = [{"text": _FAILED}]
        return
    status = progress[0]
    if status.startswith(("awaiting_input", "awaiting_approval")):
        if not entry.get("notified"):
            entry["notified"] = True
            entry["reply"] = [{"text": _WAIT, "continue": True}]
        return
    if status not in ("succeeded", "failed", "cancelled"):
        entry.pop("notified", None)
        return
    if status != "succeeded":
        entry["reply"] = [{"text": _FAILED}]
        return
    try:
        run = await agents.get_external_agent_run(
            db, channel.agent_id, entry["run"], "public", connection.user_id
        )
    except HTTPException as exc:
        if exc.status_code != 404:
            raise
        # Deleting a conversation between the status and result reads is harmless.
        entry["reply"] = [{"text": _FAILED}]
        return
    if run.application_snapshot.get("weixin_channel_id") != channel.id:
        raise StaleChannel
    result = agents.external_run_to_response(run).result
    # Only deliver explicit links in this answer. Scratch exports and old turns stay private.
    tokens = list(dict.fromkeys(_ARTIFACT.findall(result)))
    text = _ARTIFACT.sub("", result)
    text = re.sub(r"!?\[([^\]\n]*)\]\(\)", r"\1", text).strip()
    if len(text) > 6000 or len(tokens) > 8:
        text = text[:6000] + "\n请在 NexaFlow 网页查看完整回复和附件。"
    reply = [{"text": text[i : i + 1500]} for i in range(0, len(text), 1500)]
    for token in tokens[:8]:
        artifact = await get_generated_artifact(db, settings, token)
        if (
            artifact
            and artifact.run_id == run.id
            and artifact.workspace_id == connection.workspace_id
            and 0 < artifact.size_bytes <= MAX_ARTIFACT_BYTES
        ):
            reply.append({"file": token})
    entry["reply"] = reply or [{"text": "请在 NexaFlow 网页查看本次任务结果。"}]


async def _deliver(db, channel, state, settings, client, connection):
    entry = state["inbox"][0]
    part = entry["reply"].pop(0)
    artifact = None
    if "file" in part:
        artifact = await get_generated_artifact(db, settings, part["file"])
        if (
            not artifact
            or artifact.run_id != entry["run"]
            or artifact.workspace_id != connection.workspace_id
        ):
            part = {"text": "附件不可用，请在 NexaFlow 网页查看。"}
            artifact = None
    if not entry["reply"]:
        del entry["reply"]
        if not part.get("continue"):
            state["inbox"].pop(0)
    # iLink does not guarantee idempotent delivery. Mark the attempt before network I/O.
    channel.last_error = "delivery"
    await _save(db, channel, state, settings)
    if artifact:
        await client.send_file(
            state, entry["context"], artifact.filename, artifact.content
        )
    else:
        await client.send_text(state, entry["context"], part["text"])
    channel.last_error = None


async def _step(db, channel, state, settings, client):
    connection, context = await _access(db, channel, state)
    if channel.last_error == "paused":
        # Skip messages sent while access was denied. A fresh publication gives
        # us a precise resume time even if the listener has not polled yet.
        released = int(utc(context.agent.published_at or utc_now()).timestamp() * 1000)
        state["since"] = (
            released if released > state["since"] else int(utc_now().timestamp() * 1000)
        )
        channel.last_error = None
    if not state.get("inbox"):
        await db.commit()
        updates = await client.updates(state)
        if updates.get("msgs"):
            # Access can change while waiting on the long poll.
            await _access(db, channel, state)
        receive(state, updates)
        if channel.last_error == "network":
            channel.last_error = None
        return
    entry = state["inbox"][0]
    # Older encrypted checkpoints kept the version on the channel itself.
    if (
        "run" in entry
        and entry.get("version", state.get("version"))
        != context.agent.current_published_version_id
    ):
        await _retire_superseded_run(db, channel, entry, connection)
    elif "reply" in entry:
        await _deliver(db, channel, state, settings, client, connection)
    elif "run" in entry:
        await _result(db, channel, state, settings, connection)
    else:
        await _start(db, channel, state, settings, client, connection, context)


async def process(channel, settings):
    async with get_session_factory()() as db:
        state = unseal(channel.state_ciphertext, settings)
        delay = 0
        try:
            async with asyncio.timeout(105):
                await _step(db, channel, state, settings, api.client())
            if not state.get("inbox") or (
                "run" in state["inbox"][0] and "reply" not in state["inbox"][0]
            ):
                delay = 2
        except api.LoginExpired:
            await db.rollback()
            account = await integrations.connection_by_id(db, channel.connection_id)
            if account:
                await disconnect(
                    db, account.workspace_id, account.user_id, channel=channel
                )
            return
        except HTTPException as exc:
            await db.rollback()
            if exc.status_code in (403, 404):
                channel.last_error = "paused"
                state["since"] = int(utc_now().timestamp() * 1000)
            else:
                channel.last_error = "network"
            delay = 10
        except (api.ChannelError, TimeoutError, ValueError):
            await db.rollback()
            channel.last_error = channel.last_error or "network"
            delay = 10
        await _save(db, channel, state, settings, delay=delay)
