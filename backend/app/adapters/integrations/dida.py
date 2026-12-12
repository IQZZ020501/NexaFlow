"""Field names, nested JSON encoding and date validation for Dida CLI."""

from datetime import datetime, timedelta

_TASK_FIELDS = "project_id title parent_id content desc is_all_day start_date due_date time_zone reminders repeat_flag repeat_from priority sort_order items tags"
_PROJECT_FIELDS = "name color sort_order view_mode kind"
_TAG_FIELDS = "name color sort_order sort_type parent"
_FOCUS_FIELDS = "type task_id note tasks status start_time end_time pause_duration adjust_time added"
_HABIT_FIELDS = "name icon_res color sort_order status encouragement type goal step unit repeat_rule reminders record_enable section_id target_days target_start_date completed_cycles ex_dates style"


def _camel(value):
    head, *tail = value.split("_")
    return head + "".join(part.capitalize() for part in tail)


def _encode(value):
    if isinstance(value, dict):
        return {_camel(key): _encode(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_encode(item) for item in value]
    return value


def _time(value):
    result = datetime.fromisoformat(value)
    if result.utcoffset() is None:
        raise ValueError("Timezone required")
    return result


def _validate_dates(a, operation):
    if operation == "list_habit_checkins":
        for key in ("from", "to"):
            datetime.strptime(str(a[key]), "%Y%m%d")
        if a["from"] > a["to"]:
            raise ValueError("Invalid date range")
    for key in ("stamp", "target_start_date"):
        if key in a:
            datetime.strptime(str(a[key]), "%Y%m%d")
    for value in a.get("ex_dates", []):
        datetime.strptime(value, "%Y%m%d")
    for key in ("time", "op_time", "completed_time"):
        if key in a:
            _time(a[key])
    for key in ("items", "tasks"):
        for item in a.get(key, []):
            _validate_dates(item, "")
    for start, end in (
        ("start_date", "due_date"),
        ("start_date", "end_date"),
        ("due_from", "due_to"),
        ("start_time", "end_time"),
        ("begin", "end"),
    ):
        values = [
            _time(a[key]) if a.get(key) is not None else None for key in (start, end)
        ]
        if all(value is not None for value in values) and values[0] > values[1]:
            raise ValueError("Invalid time range")
    if operation == "list_focus":
        duration = _time(a["to"]) - _time(a["from"])
        if not timedelta(0) <= duration <= timedelta(days=30):
            raise ValueError("Invalid focus range")
