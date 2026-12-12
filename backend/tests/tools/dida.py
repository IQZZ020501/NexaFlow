"""Catalog and input validation for Dida CLI without a live account."""

import unittest

from jsonschema import Draft202012Validator

from app.adapters.integrations.dida_cli import commands
from app.domain.tools.integrations.dida_catalog import DIDA_OPERATIONS
from app.ports.integrations import IntegrationProviderError

START, END = "2026-11-20T14:00:00+08:00", "2026-11-20T15:00:00+08:00"
PROJECT = {"project_id": "project-1"}
TASK = {**PROJECT, "task_id": "task-1"}
CASES = [
    ("get_preference", {}),
    ("get_task", TASK),
    ("create_task", {**PROJECT, "title": "Review"}),
    ("update_task", {**TASK, "title": "Updated"}),
    ("complete_task", TASK),
    ("complete_tasks", {**PROJECT, "task_ids": ["task-1"]}),
    ("delete_task", TASK),
    (
        "move_tasks",
        {
            "moves": [
                {
                    "from_project_id": "project-1",
                    "to_project_id": "project-2",
                    "task_id": "task-1",
                }
            ]
        },
    ),
    ("assign_task", {**TASK, "assignee_username": "member@example.com"}),
    ("unassign_task", TASK),
    (
        "list_completed_tasks",
        {"project_ids": ["project-1"], "start_date": START, "end_date": END},
    ),
    (
        "filter_tasks",
        {"priority": [0, 5], "status": [-1, 0], "tag": ["work"], "kind": ["TEXT"]},
    ),
    (
        "search_tasks",
        {"keywords": "Review", "tags": ["work"], "due_from": START, "due_to": END},
    ),
    ("list_task_comments", TASK),
    ("add_task_comment", {**TASK, "title": "Done"}),
    ("delete_task_comment", {**TASK, "comment_id": "comment-1"}),
    ("list_projects", {}),
    ("get_project", PROJECT),
    ("get_project_data", PROJECT),
    ("list_project_members", PROJECT),
    ("create_project", {"name": "Work", "view_mode": "kanban", "kind": "TASK"}),
    ("update_project", {**PROJECT, "closed": False}),
    ("delete_project", PROJECT),
    ("list_project_groups", {}),
    ("create_project_group", {"name": "Work"}),
    ("update_project_group", {"group_id": "group-1", "name": "New"}),
    ("delete_project_group", {"group_id": "group-1"}),
    ("list_columns", PROJECT),
    ("create_column", {**PROJECT, "name": "Doing"}),
    ("update_column", {**PROJECT, "column_id": "column-1", "name": "Done"}),
    ("list_tags", {}),
    ("create_tag", {"name": "work", "label": "Work", "sort_order": 0}),
    ("update_tag", {"name": "work", "parent": "", "type": 1}),
    ("rename_tag", {"name": "work", "new_name": "office", "scope": 1}),
    ("delete_tag", {"name": "office"}),
    ("get_focus", {"focus_id": "focus-1", "type": 0}),
    ("list_focus", {"from": START, "to": END, "type": 1}),
    (
        "create_focus",
        {
            "type": 0,
            "start_time": START,
            "end_time": END,
            "duration": 3600,
            "relation_type": [0],
        },
    ),
    ("update_focus", {"focus_id": "focus-1", "type": 1, "added": False}),
    ("delete_focus", {"focus_id": "focus-1", "type": 0}),
    ("get_habit", {"habit_id": "habit-1"}),
    ("list_habit_sections", {}),
    ("list_habits", {}),
    (
        "create_habit",
        {
            "name": "Water",
            "goal": 8,
            "record_enable": True,
            "target_start_date": 20261120,
        },
    ),
    (
        "update_habit",
        {"habit_id": "habit-1", "record_enable": False, "ex_dates": ["20261121"]},
    ),
    (
        "create_habit_checkin",
        {"habit_id": "habit-1", "stamp": 20261120, "op_time": START, "value": 1.5},
    ),
    (
        "list_habit_checkins",
        {"habit_ids": ["habit-1", "habit-2"], "from": 20261101, "to": 20261120},
    ),
    ("list_calendar_accounts", {}),
    ("query_calendar_events", {}),
    ("list_countdowns", {}),
]


class DidaContracts(unittest.TestCase):
    def test_all_fifty_cli_business_contracts(self):
        definitions = {entry["name"]: entry for entry in DIDA_OPERATIONS}
        self.assertEqual(len(definitions), 50)
        self.assertEqual(set(definitions), {case[0] for case in CASES})
        self.assertNotIn("list_tasks", definitions)
        for operation, arguments in CASES:
            with self.subTest(operation=operation):
                schema = definitions[operation]["input_schema"]
                Draft202012Validator.check_schema(schema)
                validator = Draft202012Validator(schema)
                validator.validate(arguments)
                self.assertLessEqual(len(f"dida_{operation}_{'a' * 32}"), 64)
                for identity in ("access_token", "client_secret", "url", "user_id"):
                    self.assertFalse(
                        validator.is_valid({**arguments, identity: "forged"})
                    )

    def test_focus_habit_and_tag_options(self):
        self.assertEqual(
            commands("list_focus", {"from": START, "to": END, "type": 0}),
            [["focus", "list", "--json", f"--from={START}", f"--to={END}", "--type=0"]],
        )
        self.assertEqual(
            commands(
                "list_habit_checkins",
                {"habit_ids": ["one", "two"], "from": 20261101, "to": 20261120},
            ),
            [
                [
                    "habit",
                    "checkins",
                    "--json",
                    "--habits=one,two",
                    "--from=20261101",
                    "--to=20261120",
                ]
            ],
        )
        self.assertEqual(
            commands("rename_tag", {"name": "work", "new_name": "office", "scope": 1}),
            [
                [
                    "tag",
                    "rename",
                    "--json",
                    "--name=work",
                    "--new-name=office",
                    "--scope=1",
                ]
            ],
        )

    def test_calendar_default_range_is_omitted(self):
        self.assertEqual(
            commands("query_calendar_events", {}),
            [["calendar", "event", "query", "--json"]],
        )

    def test_invalid_paths_dates_and_obsolete_operation_never_dispatch(self):
        for operation, arguments in (
            ("get_task", {**TASK, "project_id": "../other"}),
            ("get_task", {**TASK, "task_id": "x?token=secret"}),
            ("list_focus", {"from": END, "to": START, "type": 0}),
            ("list_focus", {"from": "2026-10-01T00:00:00+08:00", "to": END, "type": 0}),
            (
                "create_focus",
                {"type": 0, "start_time": START, "end_time": "2026-11-20T15:00:00"},
            ),
            ("create_habit_checkin", {"habit_id": "habit-1", "stamp": 20260230}),
            ("query_calendar_events", {"begin": END, "end": START}),
            ("list_tasks", PROJECT),
        ):
            with self.subTest(operation=operation, arguments=arguments):
                with self.assertRaises(IntegrationProviderError):
                    commands(operation, arguments)

    def test_schemas_reject_out_of_bounds_and_unrecognized_nested_fields(self):
        definitions = {
            entry["name"]: entry["input_schema"] for entry in DIDA_OPERATIONS
        }
        for operation, arguments in (
            ("complete_tasks", {"task_ids": ["task"] * 51}),
            ("create_task", {**PROJECT, "title": "Review", "priority": 2}),
            ("update_task", {**TASK, "focus_summaries": [{"estimated_pomo": 61}]}),
            (
                "update_task",
                {**TASK, "items": [{"title": "First", "access_token": "forged"}]},
            ),
            (
                "create_focus",
                {"type": 0, "start_time": START, "end_time": END, "tasks": [{}, {}]},
            ),
            ("update_project", PROJECT),
            ("update_focus", {"focus_id": "focus-1", "type": 0}),
            ("filter_tasks", {"status": [1]}),
            ("delete_tag", {"name": "work", "scope": 2}),
            ("update_tag", {"name": "work", "type": 0}),
        ):
            with self.subTest(operation=operation):
                self.assertTrue(
                    list(
                        Draft202012Validator(definitions[operation]).iter_errors(
                            arguments
                        )
                    )
                )


def load_tests(loader, tests, pattern):
    # The command tests reuse the catalog fixtures above.
    tests.addTests(loader.loadTestsFromName("tests.tools.dida_cli"))
    return tests


if __name__ == "__main__":
    unittest.main()
