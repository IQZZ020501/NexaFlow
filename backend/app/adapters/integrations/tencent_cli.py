"""Translate validated Tencent Meeting tools into fixed tmeet 1.1.4 arguments."""

from datetime import datetime

from app.adapters.integrations.validation import resource_identifier
from app.ports.integrations import IntegrationProviderError

_INVALID = "Invalid integration operation arguments."
_PAGE = ("page_token", "page_size")
_TIMES = ("start_time", "end_time")
_SEARCH = ("query", *_TIMES, *_PAGE)
_MEETING = ("meeting_id",)
_INVITEES = ("meeting_id", "invitees")
_EDIT = ("password", "timezone", "meeting_type", "recurring_rule", "settings")
_FILE = ("record_file_id",)
_MEMBERS = ("meeting_id", "users")
_BATCH_LIMITS = {"invitees": 100, "users": 20, "emails": 50, "phones": 50}
_REPORT = ("sub_meeting_id", *_TIMES)

# Command and fixed selectors, required inputs, optional inputs. Do not let
# arguments choose another action, an account, or local file options.
_COMMANDS = {
    "list_meetings": (
        "meeting list",
        (),
        ("start_time", "is_show_all_sub_meetings", *_PAGE),
    ),
    "get_meeting": ("meeting get", _MEETING, ()),
    "get_by_code": ("meeting get", ("meeting_code",), ()),
    "list_ended": ("meeting list-ended", (), (*_TIMES, *_PAGE)),
    "search_meetings": (
        "meeting search",
        (),
        (*_SEARCH, "meeting_code", "query_field"),
    ),
    "create_meeting": ("meeting create", ("subject", *_TIMES), (*_EDIT, "invitees")),
    "update_meeting": (
        "meeting update",
        _MEETING,
        ("subject", *_TIMES, *_EDIT, "sub_meeting_id"),
    ),
    "cancel_meeting": ("meeting cancel", _MEETING, ("meeting_type", "sub_meeting_id")),
    "list_invitees": ("meeting invitees-list", _MEETING, _PAGE),
    "add_invitees": ("meeting invitees-add", _INVITEES, ()),
    "remove_invitees": ("meeting invitees-remove", _INVITEES, ()),
    "replace_invites": ("meeting invitees-replace", _INVITEES, ()),
    "search_records": (
        "record search",
        (),
        (*_SEARCH, "meeting_id", "meeting_code", "file_type", "query_field"),
    ),
    "record_download": (
        "record access --action=address",
        ("meeting_record_id",),
        _PAGE,
    ),
    "record_minutes": ("record content --action=minutes", _FILE, ("lang", "password")),
    "record_todos": ("record content --action=todos", _FILE, ("lang", "password")),
    "transcript_get": (
        "record content --action=transcript",
        _FILE,
        ("meeting_id", "pid", "limit"),
    ),
    "transcript_find": (
        "record content --action=transcript",
        (*_FILE, "text"),
        _MEETING,
    ),
    "transcript_part": ("record content --action=paragraphs", _FILE, _MEETING),
    "record_timeline": ("record content --action=timeline", _FILE, ("lang",)),
    "minutes_by_url": (
        "record content --action=minutes",
        ("share_url",),
        ("lang", "password", *_PAGE),
    ),
    "transcript_url": ("record content --action=transcript", ("share_url",), _PAGE),
    "participants": ("report participants", _MEETING, (*_REPORT, *_PAGE)),
    "waiting_log": ("report waiting-room-log", _MEETING, _PAGE),
    "export_members": ("report participants-export", _MEETING, (*_REPORT, "file_type")),
    "export_result": ("report job-result", ("job_id",), ()),
    "search_contacts": (
        "contact search",
        ("username",),
        ("job_title", "department_name"),
    ),
    "lookup_email": ("contact lookup-by-email", ("emails",), ()),
    "lookup_phone": ("contact lookup-by-phone", ("phones",), ()),
    "call_members": ("control call", _MEMBERS, ()),
    "kick_members": ("control kick", _MEMBERS, ("allow_rejoin",)),
    "waiting_control": (
        "control waiting-room",
        (*_MEMBERS, "operate_type"),
        ("allow_rejoin",),
    ),
    "search_minutes": ("minutes search", (), _SEARCH),
    "get_minutes": (
        "minutes get",
        (),
        (
            "minute_id",
            "meeting_id",
            "sub_meeting_id",
            "overview",
            "summary_points",
            "todos",
            *_PAGE,
        ),
    ),
    "live_minutes": (
        "minutes get --short-summary=true --overview=false --summary-points=false --todos=false",
        ("minute_id",),
        _PAGE,
    ),
}

_SETTINGS = {
    "only_user_join_type",
    "auto_in_waiting_room",
    "allow_screen_shared_watermark",
    "water_mark_type",
    "audio_watermark",
    "auto_record_type",
    "auto_asr",
}
_RECURRENCE = {"recurring_type", "until_type", "until_count", "until_date"}
_FLAGS = {
    "start_time": "start",
    "end_time": "end",
    "is_show_all_sub_meetings": "show-all-sub",
    "only_user_join_type": "join-type",
    "auto_in_waiting_room": "waiting-room",
}


def _time(value):
    parsed = datetime.fromisoformat(value)
    if parsed.utcoffset() is None:
        raise ValueError
    return parsed


def _meeting_options(values):
    settings = values.pop("settings", {})
    if not isinstance(settings, dict) or settings.keys() - _SETTINGS:
        raise ValueError
    if settings.get("auto_record_type", "none") not in ("none", "cloud"):
        raise ValueError
    values.update(settings)
    if "allow_screen_shared_watermark" in values:
        if values.pop("allow_screen_shared_watermark"):
            values.setdefault("water_mark_type", 0)
        elif "water_mark_type" in values:
            raise ValueError
        else:
            values["water_mark_type"] = 2

    if "recurring_rule" in values or "sub_meeting_id" in values:
        if values.setdefault("meeting_type", 1) != 1:
            raise ValueError
    elif values.get("meeting_type") == 1:
        raise ValueError
    if "recurring_rule" in values:
        rule = values.pop("recurring_rule")
        if (
            "sub_meeting_id" in values
            or not isinstance(rule, dict)
            or rule.keys() - _RECURRENCE
            or not {"recurring_type", "until_type"} <= rule.keys()
        ):
            raise ValueError
        if rule["until_type"] == 0:
            _time(rule["until_date"])
        elif "until_count" not in rule:
            raise ValueError
        values.update(rule)


def _value(key, value):
    if key in _BATCH_LIMITS:
        if not isinstance(value, list) or len(value) > _BATCH_LIMITS[key]:
            raise ValueError
        for item in value:
            if (
                not isinstance(item, str)
                or not item
                or any(c in item for c in ',\r\n"\0')
            ):
                raise ValueError
            if key in {"invitees", "users"}:
                resource_identifier(item)
        return ",".join(value)
    if key.endswith("_id"):
        return resource_identifier(value)
    if isinstance(value, bool):
        return "true" if value else "false"
    if not isinstance(value, (str, int)) or "\0" in str(value):
        raise ValueError
    return str(value)


def commands(operation: str, arguments: dict) -> list[list[str]]:
    """Build one argv, keeping all data in flag values, never a shell string."""
    if operation not in _COMMANDS:
        raise IntegrationProviderError("Unsupported integration operation.")
    command, required, optional = _COMMANDS[operation]
    try:
        if not isinstance(arguments, dict) or arguments.keys() - (*required, *optional):
            raise ValueError
        values = {key: arguments[key] for key in required}
        values.update((key, arguments[key]) for key in optional if key in arguments)
        times = [_time(values[key]) for key in _TIMES if key in values]
        if len(times) == 2 and times[0] >= times[1]:
            raise ValueError
        if operation in {"create_meeting", "update_meeting"}:
            _meeting_options(values)
        if operation == "update_meeting" and len(values) < 2:
            raise ValueError
        if operation != "replace_invites" and any(
            values.get(key) == [] for key in _BATCH_LIMITS
        ):
            raise ValueError
        if (
            operation == "cancel_meeting"
            and values.get("meeting_type") == 1
            and "sub_meeting_id" in values
        ):
            raise ValueError
        if (
            operation == "waiting_control"
            and values["operate_type"] != "expel"
            and "allow_rejoin" in values
        ):
            raise ValueError
        if operation == "get_minutes" and ("minute_id" in values) == (
            "meeting_id" in values
        ):
            raise ValueError
        if operation == "live_minutes" and values.get("page_size", 0) > 300:
            raise ValueError
        argv = [*command.split(), "--format=json"]
        for key, value in values.items():
            flag = _FLAGS.get(key, key.replace("_", "-"))
            if key == "password" and command.startswith("record "):
                flag = "pwd"
            argv.append(f"--{flag}={_value(key, value)}")
        return [argv]
    except (KeyError, TypeError, ValueError, OverflowError) as exc:
        raise IntegrationProviderError(_INVALID) from exc
