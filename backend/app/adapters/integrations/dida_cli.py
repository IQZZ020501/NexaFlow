"""Encode validated tool inputs as @suibiji/dida-cli 0.1.16 arguments."""

import json
from typing import NamedTuple

from app.adapters.integrations import dida
from app.adapters.integrations.validation import resource_identifier
from app.ports.integrations import IntegrationProviderError


class _Command(NamedTuple):
    name: str
    positional: str = ""
    options: str = ""
    required: str = ""


_TASK = "project_id task_id"
_FILTER = "project_ids start_date end_date"
_TASK_UPDATE = (
    dida._TASK_FIELDS
    + " column_id column_name kind focus_summaries status completed_time"
)
_COMMANDS = {
    "get_preference": _Command("preference get"),
    "get_task": _Command("task get", _TASK),
    "create_task": _Command(
        "task create", options=dida._TASK_FIELDS, required="project_id title"
    ),
    "update_task": _Command("task update", "task_id", _TASK_UPDATE, "project_id"),
    "complete_task": _Command("task complete", _TASK),
    "complete_tasks": _Command(
        "task complete-batch", options="project_id task_ids", required="task_ids"
    ),
    "delete_task": _Command("task delete", _TASK),
    "move_tasks": _Command("task move", options="moves", required="moves"),
    "assign_task": _Command(
        "task assign",
        options=_TASK + " assignee_username",
        required=_TASK + " assignee_username",
    ),
    "unassign_task": _Command("task unassign", options=_TASK, required=_TASK),
    "list_completed_tasks": _Command("task completed", options=_FILTER),
    "filter_tasks": _Command(
        "task filter", options=_FILTER + " priority tag kind status"
    ),
    "search_tasks": _Command(
        "task search", options="keywords project_ids tags status due_from due_to"
    ),
    "list_task_comments": _Command("task comment list", _TASK),
    "add_task_comment": _Command("task comment add", _TASK, "title", "title"),
    "delete_task_comment": _Command("task comment delete", _TASK + " comment_id"),
    "list_projects": _Command("project list"),
    "get_project": _Command("project get", "project_id"),
    "get_project_data": _Command("project data", "project_id"),
    "list_project_members": _Command("project members", "project_id"),
    "create_project": _Command(
        "project create", options=dida._PROJECT_FIELDS, required="name"
    ),
    "update_project": _Command(
        "project update", "project_id", dida._PROJECT_FIELDS + " group_id closed"
    ),
    "delete_project": _Command("project delete", "project_id"),
    "list_project_groups": _Command("project group list"),
    "create_project_group": _Command(
        "project group create", options="name", required="name"
    ),
    "update_project_group": _Command(
        "project group update", "group_id", "name", "name"
    ),
    "delete_project_group": _Command("project group delete", "group_id"),
    "list_columns": _Command("project column list", "project_id"),
    "create_column": _Command("project column create", "project_id", "name", "name"),
    "update_column": _Command(
        "project column update", "project_id column_id", "name", "name"
    ),
    "list_tags": _Command("tag list"),
    "create_tag": _Command(
        "tag create", options=dida._TAG_FIELDS + " label", required="name label"
    ),
    "update_tag": _Command(
        "tag update", options=dida._TAG_FIELDS + " type", required="name"
    ),
    "rename_tag": _Command(
        "tag rename", options="name new_name scope", required="name new_name"
    ),
    "delete_tag": _Command("tag delete", options="name scope", required="name"),
    "get_focus": _Command("focus get", "focus_id", "type", "type"),
    "list_focus": _Command(
        "focus list", options="from to type", required="from to type"
    ),
    "create_focus": _Command(
        "focus create",
        options=dida._FOCUS_FIELDS + " duration relation_type",
        required="type start_time end_time",
    ),
    "update_focus": _Command("focus update", "focus_id", dida._FOCUS_FIELDS, "type"),
    "delete_focus": _Command("focus delete", "focus_id", "type", "type"),
    "get_habit": _Command("habit get", "habit_id"),
    "list_habit_sections": _Command("habit section list"),
    "list_habits": _Command("habit list"),
    "create_habit": _Command(
        "habit create", options=dida._HABIT_FIELDS, required="name"
    ),
    "update_habit": _Command("habit update", "habit_id", dida._HABIT_FIELDS),
    "create_habit_checkin": _Command(
        "habit checkin", "habit_id", "stamp time op_time value goal status", "stamp"
    ),
    "list_habit_checkins": _Command(
        "habit checkins", options="habit_ids from to", required="habit_ids from to"
    ),
    "list_calendar_accounts": _Command("calendar account list"),
    "query_calendar_events": _Command(
        "calendar event query", options="account_id begin end"
    ),
    "list_countdowns": _Command("countdown list"),
}

# These commands have no --json option. A successful exit is their acknowledgement.
TEXT_OPERATIONS = frozenset(
    {
        "complete_task",
        "delete_task",
        "delete_task_comment",
        "delete_project",
        "delete_project_group",
        "delete_tag",
    }
)
_FLAGS = {
    "account_id": "account",
    "assignee_username": "assignee",
    "habit_ids": "habits",
    "project_id": "project",
    "project_ids": "projects",
    "repeat_flag": "repeat",
    "repeat_rule": "repeat",
    "task_ids": "tasks",
}


def _value(key, value):
    if key in ("items", "tasks"):
        return json.dumps(
            dida._encode(value), ensure_ascii=False, separators=(",", ":")
        )
    if isinstance(value, list):
        if key == "task_ids" and not 1 <= len(value) <= 50:
            raise ValueError
        if key.endswith("_ids"):
            value = [resource_identifier(item) for item in value]
        # The CLI splits CSV on every comma and trims entries without escaping.
        entries = [str(item) for item in value]
        if any(not item or "," in item or item.strip() != item for item in entries):
            raise ValueError
        # A nonempty CSV that parses to [] preserves an explicit clear on habit updates.
        return ",".join(entries) or ","
    if value is None:
        if key not in ("column_id", "parent_id", "group_id", "start_date", "due_date"):
            raise ValueError
        return "null"
    if key.endswith("_id") and key != "account_id" and value != "":
        return resource_identifier(value)
    if isinstance(value, bool):
        return "true" if value else "false"
    if not isinstance(value, (str, int, float)):
        raise ValueError
    return str(value)


def _options(operation, key, value):
    if key == "moves":
        if not value:
            raise ValueError
        for move in value:
            yield "--from=" + resource_identifier(move["from_project_id"])
            yield "--to=" + resource_identifier(move["to_project_id"])
            yield "--task=" + resource_identifier(move["task_id"])
    elif key == "focus_summaries":
        if len(value) != 1:
            raise ValueError
        for field in ("estimated_pomo", "estimated_duration"):
            if field in value[0]:
                yield f"--{field.replace('_', '-')}={value[0][field]}"
    elif key == "is_all_day":
        if value:
            yield "--all-day"
        elif operation == "update_task":
            yield "--no-all-day"
    elif key == "closed":
        yield "--closed" if value else "--no-closed"
    else:
        flag = _FLAGS.get(key, key.replace("_", "-"))
        if key == "task_id" and operation in ("assign_task", "unassign_task"):
            flag = "task"
        yield f"--{flag}={_value(key, value)}"


def commands(operation: str, arguments: dict) -> list[list[str]]:
    """Return one fixed command after the tool runtime has validated the input schema."""
    if operation not in _COMMANDS:
        raise IntegrationProviderError("Unsupported integration operation.")
    spec = _COMMANDS[operation]
    try:
        positional = spec.positional.split()
        options = spec.options.split()
        if not isinstance(arguments, dict) or set(arguments).difference(
            positional, options
        ):
            raise ValueError
        if any(key not in arguments for key in spec.required.split()):
            raise ValueError
        dida._validate_dates(arguments, operation)
        argv = spec.name.split()
        if operation not in TEXT_OPERATIONS:
            argv.append("--json")
        operands = [resource_identifier(arguments[key]) for key in positional]
        if operation == "update_task":
            argv.append("--id=" + operands[0])
        for key in options:
            if key not in arguments:
                continue
            if key == "keywords":
                operands.append(arguments[key])
            else:
                argv.extend(_options(operation, key, arguments[key]))
        if operands:
            argv.extend(["--", *operands])
        if any("\x00" in item for item in argv):
            raise ValueError
        return [argv]
    except (KeyError, TypeError, ValueError, OverflowError) as exc:
        raise IntegrationProviderError(
            "Invalid integration operation arguments."
        ) from exc
