"""CLI contracts for the personal Dida integration, without a live account."""

import unittest

from tests.tools.dida import CASES, END, PROJECT, START, TASK

from app.adapters.integrations.dida_cli import TEXT_OPERATIONS, commands
from app.domain.tools.integrations.dida_catalog import DIDA_OPERATIONS
from app.ports.integrations import IntegrationProviderError


class DidaCliTests(unittest.TestCase):
    def test_every_business_tool_has_one_fixed_command(self):
        catalog = {entry["name"]: entry for entry in DIDA_OPERATIONS}
        self.assertEqual(set(catalog), {case[0] for case in CASES})
        self.assertEqual(len(TEXT_OPERATIONS), 6)
        for operation, arguments, *_ in CASES:
            with self.subTest(operation=operation):
                [argv] = commands(operation, arguments)
                command = catalog[operation]["description"].split("DIDA CLI: dida ")[1]
                prefix = command.removesuffix(".").split()
                self.assertEqual(argv[: len(prefix)], prefix)
                self.assertEqual("--json" in argv, operation not in TEXT_OPERATIONS)
                self.assertTrue(all(isinstance(item, str) for item in argv))
                with self.assertRaises(IntegrationProviderError):
                    commands(operation, {**arguments, "access_token": "not-allowed"})

    def test_positionals_and_free_text_are_data(self):
        self.assertEqual(
            commands("get_task", TASK),
            [["task", "get", "--json", "--", "project-1", "task-1"]],
        )
        self.assertEqual(
            commands("search_tasks", {"keywords": "--help", "status": [-1, 0]}),
            [["task", "search", "--json", "--status=-1,0", "--", "--help"]],
        )
        self.assertEqual(
            commands(
                "create_task",
                {**PROJECT, "title": "--version text", "is_all_day": False},
            ),
            [
                [
                    "task",
                    "create",
                    "--json",
                    "--project=project-1",
                    "--title=--version text",
                ]
            ],
        )
        self.assertEqual(
            commands("delete_task_comment", {**TASK, "comment_id": "c"}),
            [["task", "comment", "delete", "--", "project-1", "task-1", "c"]],
        )

    def test_task_updates_preserve_types_and_explicit_clears(self):
        [argv] = commands(
            "update_task",
            {
                **TASK,
                "is_all_day": False,
                "tags": [],
                "due_date": None,
                "column_name": "Doing",
                "parent_id": None,
                "repeat_flag": "RRULE:FREQ=DAILY",
                "items": [{"title": "第一项", "is_all_day": False}],
                "focus_summaries": [{"estimated_pomo": 0, "estimated_duration": 60}],
            },
        )
        self.assertEqual(
            argv,
            [
                "task",
                "update",
                "--json",
                "--id=task-1",
                "--project=project-1",
                "--parent-id=null",
                "--no-all-day",
                "--due-date=null",
                "--repeat=RRULE:FREQ=DAILY",
                '--items=[{"title":"第一项","isAllDay":false}]',
                "--tags=,",
                "--column-name=Doing",
                "--estimated-pomo=0",
                "--estimated-duration=60",
                "--",
                "task-1",
            ],
        )
        self.assertIn(
            "--all-day", commands("update_task", {**TASK, "is_all_day": True})[0]
        )
        self.assertIn(
            "--no-closed", commands("update_project", {**PROJECT, "closed": False})[0]
        )
        self.assertIn(
            "--closed", commands("update_project", {**PROJECT, "closed": True})[0]
        )

    def test_bulk_commands_are_single_process_operations(self):
        self.assertEqual(
            commands("complete_tasks", {"task_ids": ["one", "two"]}),
            [["task", "complete-batch", "--json", "--tasks=one,two"]],
        )
        self.assertEqual(
            commands(
                "move_tasks",
                {
                    "moves": [
                        {
                            "from_project_id": "p",
                            "to_project_id": "q",
                            "task_id": "one",
                        },
                        {
                            "from_project_id": "r",
                            "to_project_id": "s",
                            "task_id": "two",
                        },
                    ]
                },
            ),
            [
                [
                    "task",
                    "move",
                    "--json",
                    "--from=p",
                    "--to=q",
                    "--task=one",
                    "--from=r",
                    "--to=s",
                    "--task=two",
                ]
            ],
        )

    def test_operation_specific_flags(self):
        self.assertEqual(
            commands("assign_task", {**TASK, "assignee_username": "member"}),
            [
                [
                    "task",
                    "assign",
                    "--json",
                    "--project=project-1",
                    "--task=task-1",
                    "--assignee=member",
                ]
            ],
        )
        self.assertEqual(
            commands("query_calendar_events", {"account_id": "member@example.com"}),
            [["calendar", "event", "query", "--json", "--account=member@example.com"]],
        )
        self.assertEqual(
            commands(
                "update_focus",
                {
                    "focus_id": "f",
                    "type": 1,
                    "task_id": "one",
                    "added": False,
                    "tasks": [{"task_id": "one"}],
                },
            ),
            [
                [
                    "focus",
                    "update",
                    "--json",
                    "--type=1",
                    "--task-id=one",
                    '--tasks=[{"taskId":"one"}]',
                    "--added=false",
                    "--",
                    "f",
                ]
            ],
        )
        self.assertEqual(
            commands(
                "update_habit",
                {
                    "habit_id": "h",
                    "record_enable": True,
                    "reminders": [],
                    "repeat_rule": "daily",
                },
            ),
            [
                [
                    "habit",
                    "update",
                    "--json",
                    "--repeat=daily",
                    "--reminders=,",
                    "--record-enable=true",
                    "--",
                    "h",
                ]
            ],
        )

    def test_invalid_inputs_fail_before_starting_a_process(self):
        for operation, arguments in (
            ("auth", {}),
            ("task delete", TASK),
            ("create_task", PROJECT),
            ("get_task", {**TASK, "task_id": "../bad"}),
            ("list_focus", {"from": END, "to": START, "type": 1}),
            ("update_task", {**TASK, "title": "bad\x00value"}),
            ("update_task", {**TASK, "tags": ["ambiguous,tag"]}),
            ("update_task", {**TASK, "focus_summaries": [{}, {}]}),
            ("complete_tasks", {"task_ids": ["one"] * 51}),
            ("complete_tasks", {"task_ids": []}),
            ("move_tasks", {"moves": []}),
            ("get_project", {}),
            ("create_project", {"name": None}),
            ("create_project", {"name": {}}),
        ):
            with self.subTest(operation=operation, arguments=arguments):
                with self.assertRaises(IntegrationProviderError) as error:
                    commands(operation, arguments)
                self.assertFalse(error.exception.uncertain)


if __name__ == "__main__":
    unittest.main()
