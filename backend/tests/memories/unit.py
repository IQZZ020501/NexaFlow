"""Pure memory rules and disposable runtime projections."""

import asyncio
import json
import unittest
from datetime import timedelta
from types import SimpleNamespace
from unittest import mock
from unittest.mock import AsyncMock

from langchain_core.messages import HumanMessage, SystemMessage

from app.application.agents.runs.suggestions import generate_suggested_questions
from app.application.memories.interests import record_interests
from app.domain.agents.runtime.capabilities import CapabilityRegistry
from app.domain.agents.runtime.extensions import ExtensionRuntime
from app.domain.agents.runtime.session import PERSONAL_CONTEXT_MARKER, AgentSession
from app.domain.agents.runtime.usage import empty_usage
from app.domain.memories.interests import InterestSignal, interest_signals
from app.domain.memories.services import parse_candidates, select_memories
from app.entities.defaults import utc_now
from app.entities.memories import UserInterest, UserMemory


class MemoryTests(unittest.TestCase):
    def test_only_distinct_recent_conversations_count_toward_suggestion(self):
        now = utc_now()
        observation = UserInterest(
            topic="Agent",
            topic_key="agent",
            conversations={
                "old": (now - timedelta(days=31)).timestamp(),
                "recent": (now - timedelta(days=8)).timestamp(),
            },
        )
        signal = InterestSignal("Agent", [], "Agent 如何工作", False)
        run = SimpleNamespace(id="run", created_at=now, conversation_id="current")
        with mock.patch(
            "app.application.memories.interests.repository", new=AsyncMock()
        ) as data:
            data.list_interests.return_value = [observation]
            asyncio.run(record_interests(None, "profile", run, [signal]))
            self.assertEqual(set(observation.conversations), {"recent", "current"})
            self.assertEqual(observation.status, "observed")
            self.assertFalse(observation.source_quote)
            run.conversation_id = "another"
            asyncio.run(record_interests(None, "profile", run, [signal]))
            self.assertEqual(observation.status, "pending")
            self.assertEqual(observation.source_quote, signal.quote)

    def test_interest_signals_require_user_evidence_and_never_become_memories(self):
        source = "我长期关注 AI Agent 的运行时"
        signal = {
            "category": "interest",
            "source_index": 0,
            "topic": "AI Agent",
            "quote": source,
            "keywords": ["AI", "ai", "运行时", "模型自行补充"],
        }
        text = json.dumps([signal, signal])
        [accepted] = interest_signals(text, [source])
        self.assertTrue(accepted.explicit)
        self.assertEqual(accepted.keywords, ["AI", "运行时"])
        self.assertFalse(
            parse_candidates(text, [source], automatic=True, project_id="")
        )
        for quote, explicit in (
            ("如何部署 AI Agent？", False),
            ("我對 AI Agent 很感興趣", True),
            ("我想持续关注 AI Agent 的新进展", True),
            ("我最近对 AI Agent 比较感兴趣", True),
            ("以后 AI Agent 有更新请告诉我", True),
            ("I follow AI Agent development", True),
        ):
            [result] = interest_signals(
                json.dumps([{**signal, "quote": quote, "explicit": True}]), [quote]
            )
            self.assertEqual(result.explicit, explicit)
        for patch in (
            {"topic": "系统生成"},
            {"topic": ["AI"]},
            {"category": "preference"},
            {"source_index": True},
            {"source_index": 1},
            {"quote": "助手说的话"},
            {"keywords": 1},
        ):
            self.assertFalse(
                interest_signals(json.dumps([{**signal, **patch}]), [source])
            )
        for suffix in (
            "，但现在不再关注",
            " password",
            " Bearer secret",
            " 1234567890",
        ):
            self.assertFalse(interest_signals(text, [source + suffix]))
        for message in (
            "如果我长期关注 AI，应该选什么？",
            "用户说‘我长期关注 AI’",
            "我长期关注 AI 的并不是技术",
            "例如我长期关注 AI",
            "我长期关注 AIGC",
            "我长期关注 AI 是什么意思？",
            "我长期关注 AI 吗？",
        ):
            excerpt = {**signal, "quote": "我长期关注 AI", "topic": "AI"}
            matches = interest_signals(json.dumps([excerpt]), [message])
            self.assertFalse(any(result.explicit for result in matches), message)
        for invalid in ("{}", "[]", "not JSON", "[null]"):
            self.assertFalse(interest_signals(invalid, [source]))

    def test_task_recall_requires_exact_scope_and_handles_short_followups(self):
        now = utc_now()
        scope = {"agent_id": "a", "access_source": "public"}
        items = [
            UserMemory(
                **scope, project_id="p", category="progress", key="论文", content="已完成引言"
            ),
            UserMemory(
                **scope, project_id="p", category="experience", key="xlsx",
                content="先核对表头", recall_terms="电子表格 Excel",
            ),
            UserMemory(
                **scope, project_id="p", category="episode", key="月报", content="已生成月报"
            ),
        ]
        for change in ({"agent_id": "b"}, {"access_source": "console"}):
            self.assertEqual(
                select_memories(items, "继续写论文", "p", now, **{**scope, **change}), []
            )
        for project_id in ("", "q"):
            self.assertEqual(select_memories(items, "论文", project_id, now, **scope), [])
        self.assertEqual(select_memories(items, "继续", "p", now), [])
        self.assertEqual(select_memories(items, "天气", "p", now, **scope), [])
        for query, category in (
            ("接着做", "progress"), ("继续", "progress"), ("pick up where we left off", "progress"),
            ("电子表格", "experience"), ("上次月报", "episode"),
        ):
            selected = select_memories(items, query, "p", now, **scope)
            self.assertEqual(selected[0]["category"], category)
            self.assertNotIn("recall_terms", selected[0])
        items[0].expires_at = now
        self.assertEqual(select_memories(items, "继续", "p", now, **scope), [])

    def test_explicit_followups_keep_task_memories_with_a_full_preference_budget(self):
        now = utc_now()
        tasks = [
            UserMemory(
                agent_id="a", access_source="public", project_id="p",
                category="progress", key="论文", content="已完成引言",
            ),
            UserMemory(
                agent_id="a", access_source="public", project_id="p",
                category="episode", key="月报", content="已生成月报",
            ),
        ]
        for query, size, expected, remaining in (
            ("继续", 10, ["progress"], 7),
            ("上次任务", 10, ["episode"], 7),
            ("继续上次的月报", 10, ["progress", "episode"], 6),
            ("月报", 10, [], 8),
            ("继续", 600, ["progress"], 3),
            ("上次任务", 600, ["episode"], 3),
            ("继续上次的月报", 600, ["progress", "episode"], 3),
            ("月报", 600, [], 4),
        ):
            with self.subTest(size=size, query=query):
                preferences = [
                    UserMemory(key=f"p{i}", content="偏好" * (size // 2)) for i in range(8)
                ]
                selected = select_memories(
                    preferences + tasks, query, "p", now, agent_id="a", access_source="public"
                )
                self.assertEqual(
                    [item["category"] for item in selected], expected + ["preference"] * remaining
                )
                self.assertLessEqual(sum(len(item["content"]) for item in selected), 2400)

    def test_task_evidence_cannot_write_shared_preferences_or_fake_success(self):
        answer = "处理销售表格时跳过前三行后成功读取了数据。"
        task = {"answer": answer, "tools": [{"kind": "bash", "status": "succeeded"}]}
        candidate = {
            "action": "upsert", "category": "experience", "scope": "task",
            "key": "表头读取", "content": "处理销售表格时跳过前三行。",
            "quote": "跳过前三行后成功读取了数据", "recall_terms": ["Excel", "电子表格"],
        }

        def parse(patch=None, **kwargs):
            options = {"automatic": True, "project_id": "p", "task": task, **kwargs}
            return parse_candidates(
                json.dumps([{**candidate, **(patch or {})}]), ["处理销售表格"], **options
            )

        accepted = parse()[0]
        self.assertEqual(accepted["project_id"], "p")
        self.assertEqual(accepted["origin"], "automatic")
        self.assertIn("Excel", accepted["recall_terms"])
        self.assertFalse(parse(automatic=False))
        self.assertFalse(parse(task=None))
        self.assertFalse(parse(task={**task, "tools": []}))
        self.assertFalse(parse({"category": "progress"}, project_id=""))
        self.assertTrue(parse({"category": "episode"}, project_id=""))
        for patch in (
            {"quote": "编造的工作结果"}, {"category": "preference", "source_index": 0},
            {"scope": "user"}, {"action": "delete"}, {"key": "password"},
            {"content": "/api/v1/artifacts/private"}, {"content": "Bearer testing-secret"},
        ):
            self.assertFalse(parse(patch))

    def test_scope_expiry_and_relevance(self):
        now = utc_now()
        items = [
            UserMemory(key="language", content="请使用中文"),
            UserMemory(category="goal", key="docker", content="学习 Docker"),
            UserMemory(category="background", key="gardening", content="园艺"),
            UserMemory(
                category="project",
                project_id="other",
                key="docker",
                content="Other secret",
            ),
            UserMemory(
                key="old", content="expired", expires_at=now - timedelta(days=1)
            ),
        ]
        selected = select_memories(items, "Docker 部署", "current", now)
        self.assertEqual([item["key"] for item in selected], ["language", "docker"])
        self.assertLessEqual(sum(len(item["content"]) for item in selected), 2400)

    def test_only_source_backed_eligible_statements(self):
        candidate = {
            "action": "upsert",
            "category": "preference",
            "scope": "user",
            "key": "style",
            "content": "回答简洁",
            "source_index": 0,
            "quote": "回答简洁",
        }
        source = ["我希望回答简洁"]
        self.assertEqual(
            parse_candidates(
                json.dumps([candidate]), source, automatic=False, project_id=""
            ),
            [],
        )
        accepted = parse_candidates(
            json.dumps([candidate]),
            ["请记住，回答简洁"],
            automatic=False,
            project_id="",
        )
        self.assertEqual(accepted[0]["origin"], "explicit")
        fenced = "```json\n" + json.dumps([candidate]) + "\n```"
        self.assertEqual(
            parse_candidates(fenced, ["请记住，回答简洁"], automatic=False, project_id=""),
            accepted,
        )
        for patch in (
            {"quote": "assistant invented"},
            {"source_index": True},
            {"content": "password: secret"},
            {"scope": "other"},
            {"category": "project"},
            {"action": "delete"},
        ):
            self.assertEqual(
                parse_candidates(
                    json.dumps([{**candidate, **patch}]),
                    source,
                    automatic=True,
                    project_id="",
                ),
                [],
            )
        for invalid in ("not-json", "{}", "[null]", '["text"]'):
            self.assertEqual(
                parse_candidates(invalid, source, automatic=True, project_id=""), []
            )

    def test_personalization_is_refreshed_and_excluded_from_compaction(self):
        async def check():
            seen = []

            async def prepare(messages, _tools, **_kwargs):
                seen.append(messages)
                return messages, empty_usage()

            context = SimpleNamespace(
                restore=lambda _: None,
                prepare=prepare,
                memory=None,
                context_window=32768,
                tokens=lambda *_: 1,
            )
            personal = AsyncMock(side_effect=["Private preference", ""])
            session = AgentSession(
                CapabilityRegistry(ExtensionRuntime([]), []),
                context,
                personal_context=personal,
            )
            state = {
                "messages": [
                    SystemMessage(content="system"),
                    HumanMessage(content="Question"),
                ],
                "model_usage": empty_usage(),
                "harness": {},
                "events": [],
            }
            first = await session.prepare_turn(state)
            self.assertTrue(
                first["messages"][-1].additional_kwargs.get(PERSONAL_CONTEXT_MARKER)
            )
            second = await session.prepare_turn(first)
            self.assertFalse(
                any(
                    message.additional_kwargs.get(PERSONAL_CONTEXT_MARKER)
                    for message in second["messages"]
                )
            )
            self.assertFalse(
                any(
                    "Private preference" in str(message.content)
                    for messages in seen
                    for message in messages
                )
            )

        asyncio.run(check())

    def test_suggestions_can_be_empty_and_receive_bounded_context(self):
        async def check():
            model = SimpleNamespace(
                ainvoke=AsyncMock(
                    return_value=SimpleNamespace(
                        text="[]", usage_metadata={}, response_metadata={}
                    )
                )
            )
            questions, _ = await generate_suggested_questions(
                model,
                "Deploy?",
                "Done",
                provider_type="openai_compatible",
                request_params={},
                timeout_seconds=1,
                related_context="Docker background" * 1000,
            )
            self.assertEqual(questions, [])
            messages = model.ainvoke.call_args.args[0]
            self.assertIn("take precedence", messages[0]["content"])
            self.assertEqual(
                len(json.loads(messages[1]["content"])["related_context"]), 9000
            )

        asyncio.run(check())


if __name__ == "__main__":
    unittest.main()
