"""Private reproducible install plans. A plan is never an installation grant."""

import hashlib
import json
import re

from fastapi import HTTPException

from app.application.workspaces.service import build_workspace_context
from app.entities.defaults import utc_now
from app.infra.db.repositories.agents import repository as runs
from app.infra.db.repositories.identity import users
from app.infra.db.repositories.projects import chat, repository
from app.infra.execution.network import NODE_PACKAGE_DOMAINS, PYTHON_PACKAGE_DOMAINS

_REGISTRIES = {"node": NODE_PACKAGE_DOMAINS, "python": PYTHON_PACKAGE_DOMAINS}
_BASH = "run:bash"
_MAX_LOCK_BYTES = 8192


def _eligible(run, key, manager):
    profile = run.application_snapshot.get("execution_profile", {})
    if not profile.get("fingerprint") or manager not in _REGISTRIES:
        return False
    if not set(_REGISTRIES[manager]).issubset(profile.get("egress_domains", ())):
        return False
    if key != _BASH and not any(
        skill.get("version_id") == key for skill in run.skill_snapshots
    ):
        return False
    builtin = "install_dependencies" if key == _BASH else "skill_dependency_install"
    return any(
        item.get("execution_spec", {}).get("builtin") == builtin
        for item in run.tool_snapshots
    )


async def _tree(db, run, private, *, lock):
    """A conversation may belong to an owner's shared, read-only source tree."""
    if (
        private is None
        or private.workspace_id != run.workspace_id
        or private.created_by_user_id != run.consumer_id
        or run.access_source not in {"console", "public"}
        or run.parent_run_id
    ):
        return None
    shared = run.application_snapshot.get("chat_project")
    if run.access_source == "public":
        conversation = await chat.get_conversation(
            db, run.agent_id, run.consumer_id, run.conversation_id
        )
        if conversation and conversation.workspace_id != run.workspace_id:
            return None
        # A regenerated Run can retain source versions from an earlier membership.
        if (conversation.project_id if conversation else None) != (shared or {}).get(
            "id"
        ):
            return None
    if not shared:
        return private
    if (
        run.access_source != "public"
        or shared.get("workspace_id") != run.workspace_id
        or shared.get("agent_id") != run.agent_id
        or shared.get("owner_id") != run.consumer_id
    ):
        return None
    project = await chat.get_project(db, shared["id"])
    if (
        not project
        or project.archived
        or project.dissolved_at
        or project.workspace_id != run.workspace_id
        or project.agent_id != run.agent_id
        or project.owner_user_id != run.consumer_id
        or project.file_tree_id != shared["source_tree"]["id"]
    ):
        return None
    tree = await repository.get_project(db, project.file_tree_id, lock=lock)
    if (
        tree
        and tree.workspace_id == run.workspace_id
        and tree.created_by_user_id == run.consumer_id
    ):
        return tree
    return None


def _fingerprint(run, tree):
    # Published Agents can execute as a different principal from the consumer.
    scope = [
        run.workspace_id,
        run.agent_id,
        run.access_source,
        run.consumer_id,
        run.execution_user_id,
        tree.id,
        run.application_snapshot["execution_profile"]["fingerprint"],
    ]
    return hashlib.sha256(json.dumps(scope, separators=(",", ":")).encode()).hexdigest()


def _locks(tree, fingerprint):
    saved = tree.dependency_locks
    return saved["locks"] if saved.get("fingerprint") == fingerprint else {}


async def freeze_dependencies(db, run, private):
    fingerprint = run.application_snapshot.get("execution_profile", {}).get(
        "fingerprint"
    )
    if not fingerprint:
        return {}
    tree = await _tree(db, run, private, lock=False)
    if not tree:
        return {}
    result = {}
    for key, steps in _locks(tree, _fingerprint(run, tree)).items():
        for step in steps:
            if _eligible(run, key, step["manager"]):
                result.setdefault(key, []).append(step)
    return result


def _steps(locks, key, manager):
    return [step for step in locks.get(key, ()) if step["manager"] == manager]


def _replace(locks, key, manager, steps):
    other = [step for step in locks.get(key, ()) if step["manager"] != manager]
    return {**locks, key: [*other, *steps]}


async def _scope(db, context, arguments):
    if (
        context.origin != "agent"
        or not context.run_id
        or not context.run_worker_task_id
        or not context.approval_required
        or context.access_source not in {"public", "console"}
    ):
        return None
    run = await runs.get_agent_run_by_id(db, context.run_id)
    if (
        not run
        or run.workspace_id != context.workspace_id
        or run.execution_user_id != context.execution_user_id
        or run.access_source != context.access_source
        or run.worker_task_id != context.run_worker_task_id
        or run.parent_run_id
    ):
        return None
    project = run.application_snapshot.get("project", {})
    key = arguments.get("version_id", _BASH)
    manager = arguments["manager"]
    if (
        project.get("owner_id") != run.consumer_id
        or project.get("conversation_scope")
        != [
            run.workspace_id,
            run.agent_id,
            run.access_source,
            run.consumer_id,
            run.conversation_id,
        ]
        or not _eligible(run, key, manager)
    ):
        return None
    state = await repository.get_run_state(db, run.id)
    if not state or state.project_id != project["id"]:
        return None
    return (
        run,
        state,
        key,
        manager,
        _steps(project.get("dependency_locks", {}), key, manager),
    )


async def project_dependency_hash(db, context, arguments):
    """Pin a fresh approved install only when it replays the same sequence."""
    scope = await _scope(db, context, arguments)
    if not scope:
        return None
    _, state, key, manager, frozen = scope
    installed = _steps(state.dependency_locks, key, manager)
    index = len(installed)
    if (
        index < len(frozen)
        and installed == frozen[:index]
        and sorted(arguments["packages"]) == frozen[index]["packages"]
    ):
        return frozen[index]["environment_hash"]
    return None


async def checkpoint_dependencies(db, context, invocation):
    """Commit only confirmed, owner-approved steps with the invocation ledger."""
    if (
        invocation.status != "succeeded"
        or not invocation.approved_at
        or not invocation.approved_by_user_id
    ):
        return
    scope = await _scope(db, context, invocation.arguments)
    if not scope:
        return
    run, state, key, manager, frozen = scope
    if (
        invocation.approved_by_user_id != run.consumer_id
        or not await repository.lock_run_writer(
            db, run.id, context.run_worker_task_id, utc_now()
        )
    ):
        return
    result = invocation.result_data
    packages = sorted(invocation.arguments["packages"])
    if (
        not isinstance(result, dict)
        or result.get("exit_code") != 0
        or result.get("manager") != manager
        or result.get("packages") != packages
        or not re.fullmatch(r"[0-9a-f]{64}", str(result.get("environment_hash")))
    ):
        return
    owner = await users.get_user_by_id(db, run.consumer_id)
    if owner is None or not owner.is_active:
        return
    try:
        await build_workspace_context(db, owner, run.workspace_id)
    except HTTPException:
        return
    # Only lock the tree being updated. Run creation can already hold the
    # shared source tree while opening a conversation's private work tree.
    private = await repository.get_project(
        db, state.project_id, lock=not run.application_snapshot.get("chat_project")
    )
    tree = await _tree(db, run, private, lock=True)
    if not tree:
        return
    previous = _steps(state.dependency_locks, key, manager)
    if any(item["packages"] == packages for item in previous):
        return
    step = {
        "manager": manager,
        "packages": packages,
        "environment_hash": result["environment_hash"],
    }
    steps = [*previous, step]
    state.dependency_locks = _replace(state.dependency_locks, key, manager, steps)
    state.updated_at = utc_now()
    await repository.save_run_state(db, state)
    fingerprint = _fingerprint(run, tree)
    current = _locks(tree, fingerprint)
    existing = _steps(current, key, manager)
    # A sibling conversation may have published a newer environment. Partial
    # restores and stale writers must never replace its complete lock.
    if existing not in (frozen, previous) or steps == existing[: len(steps)]:
        return
    updated = _replace(current, key, manager, steps)
    if len(json.dumps(updated, separators=(",", ":")).encode()) > _MAX_LOCK_BYTES:
        return
    tree.dependency_locks = {"fingerprint": fingerprint, "locks": updated}
    await repository.save_project(db, tree)
