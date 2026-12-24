"""Workflow control flow, checkpoint recovery and bounded HTTP requests."""

import asyncio
import json
import unittest
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from functools import partial
from typing import Any
from unittest.mock import Mock, patch

import httpx2
import tests.support

from app.application.workflows.nodes.executor import execute_workflow_node
from app.domain.workflows.runtime.control import NodeFailure
from app.domain.workflows.runtime.engine import (
    NodeState,
    WorkflowEngine,
    WorkflowEngineError,
    WorkflowEngineState,
    WorkflowValidationError,
    validate_graph,
)
from app.ports.llm import ModelAdmissionBusy
from app.ports.workflow_http import WorkflowHttpError, request_http
from app.schemas.workflows.contracts import HttpNodeConfig

URL = "https://api.example.org/list"


def node(name, kind, **config):
    return {
        "id": name,
        "position": {"x": 0, "y": 0},
        "data": {"title": name, "type": kind, "config": config},
    }


def chain(*middle, output):
    nodes = [
        node("start", "start"),
        *middle,
        node("end", "end", outputs={"result": output}),
    ]
    return {
        "nodes": nodes,
        "edges": [
            {"id": str(i), "source": a["id"], "target": b["id"]}
            for i, (a, b) in enumerate(zip(nodes, nodes[1:]))
        ],
    }


def engine(graph, steps=100):
    return WorkflowEngine(
        graph,
        max_steps=steps,
        max_model_tokens=100,
        deadline_at=datetime.now(UTC) + timedelta(seconds=10),
    )


def loop(*, items=None, body=None, stop: bool | str = False):
    return chain(
        node(
            "each",
            "iteration",
            items=[1, 2, 3] if items is None else items,
            initial="a",
        ),
        body or node("body", "variable", value="{{each.previous}}-{{each.item}}"),
        node("collect", "iteration-end", value="{{body.value}}", stop_when=stop),
        output="{{collect.results}}",
    )


scope = Mock(run=Mock(goal="hello"))
execute = partial(execute_workflow_node, scope)


class IterationTests(unittest.IsolatedAsyncioTestCase):
    async def test_order_stop_empty_and_count(self):
        for graph, expected in (
            (loop(), ["a-1", "a-1-2", "a-1-2-3"]),
            (loop(items=[]), []),
            (
                loop(items=[False, True, False], stop="{{each.item}}"),
                ["a-False", "a-False-True"],
            ),
        ):
            result = await engine(graph).run({}, execute)
            self.assertEqual(result.outputs["result"], expected)
            self.assertNotIn("each", result.state.node_outputs)
            self.assertFalse(result.state.iterations)
        graph = loop()
        graph["nodes"][1]["data"]["config"] = {
            "mode": "repeat",
            "count": 2,
            "initial": "x",
        }
        result = await engine(graph).run({}, execute)
        self.assertEqual(result.outputs["result"], ["x-0", "x-0-1"])
        self.assertEqual(result.state.step_count, 8)

    async def test_checkpoint_resumes_at_next_item(self):
        scheduler = engine(loop())
        saved = {}

        async def checkpoint(transition, state):
            if transition.node.id == "collect":
                saved.update(json.loads(json.dumps(state.to_dict())))
                raise asyncio.CancelledError

        with self.assertRaises(asyncio.CancelledError):
            await scheduler.run({}, execute, on_node_finished=checkpoint)
        self.assertEqual(saved["iterations"], {"each": ["a-1"]})
        resumed = await scheduler.run(
            {}, execute, state=WorkflowEngineState.from_dict(saved)
        )
        self.assertEqual(resumed.outputs["result"], ["a-1", "a-1-2", "a-1-2-3"])
        self.assertEqual(resumed.state.step_count, 11)

    async def test_invalid_input_and_step_limit(self):
        with self.assertRaisesRegex(WorkflowEngineError, "step limit"):
            await engine(loop(), steps=4).run({}, execute)
        for graph in (loop(items="{{start.question}}"), loop(stop="{{each.item}}")):
            with self.assertRaises(WorkflowEngineError):
                await engine(graph).run({}, execute)
        scheduler = engine(loop())
        scheduler.deadline_at = datetime.now(UTC)
        with self.assertRaisesRegex(WorkflowEngineError, "deadline"):
            await scheduler.run({}, execute)

    def test_invalid_regions_references_and_policies(self):
        leak = loop()
        leak["nodes"][-1]["data"]["config"]["outputs"]["result"] = "{{body.value}}"
        disabled = chain(node("a", "http", url=URL), output="x")
        disabled["edges"][-1]["sourceHandle"] = "error"
        mixed = loop()
        mixed["edges"].append({"id": "cross", "source": "start", "target": "body"})
        for graph in (
            leak,
            mixed,
            disabled,
            chain(node("a", "variable", value=1, retry_count=2), output="x"),
            loop(items=list(range(33))),
            loop(items="abc"),
            loop(stop="yes"),
            loop(body=node("body", "http", url=URL, method="POST")),
            loop(body=node("body", "llm", prompt="x", mcp_enable=True)),
            loop(body=node("body", "iteration", items=[])),
            chain(node("a", "iteration", items=[1]), output="x"),
            chain(node("a", "iteration-end", value="x"), output="x"),
            chain(
                node("a", "llm", prompt="x", retry_count=1, mcp_enable=True), output="x"
            ),
            chain(node("a", "http", url=URL, error_branch=True), output="x"),
        ):
            with self.assertRaises(WorkflowValidationError):
                validate_graph(graph)

    async def test_retry_state_survives_resume_and_never_intercepts_admission(self):
        graph = chain(node("request", "http", url=URL, retry_count=1), output="done")
        state = engine(graph).initial_state()

        async def fail(node, context):
            if node.id == "request":
                raise NodeFailure("temporary", transient=True)
            return await execute(node, context)

        async def interrupt(transition, _):
            if transition.status == NodeState.FAILED:
                raise asyncio.CancelledError

        with self.assertRaises(asyncio.CancelledError):
            await engine(graph).run({}, fail, state=state, on_node_finished=interrupt)
        restored = WorkflowEngineState.from_dict(
            json.loads(json.dumps(state.to_dict()))
        )
        self.assertEqual(restored.retries, {"request": 1})
        with self.assertRaisesRegex(WorkflowEngineError, "temporary"):
            await engine(graph).run({}, fail, state=restored)
        self.assertEqual(restored.step_count, 3)

        async def busy(node, context):
            if node.id == "request":
                raise ModelAdmissionBusy()
            return await execute(node, context)

        with self.assertRaises(ModelAdmissionBusy):
            await engine(graph).run({}, busy, state=state)
        self.assertEqual(state.step_count, 2)


class HttpTests(unittest.IsolatedAsyncioTestCase):
    async def request(
        self,
        respond,
        *,
        method="GET",
        body=None,
        params=None,
        domains=("api.example.org",),
    ):
        with patch(
            "app.adapters.workflow_http.public_http_transport",
            return_value=httpx2.MockTransport(respond),
        ):
            return await request_http(
                method,
                URL,
                allowed_domains=domains,
                body=body,
                params=params or {},
                timeout=1,
            )

    def test_destinations_and_retry_policy(self):
        for url in (
            "http://localhost",
            "https://10.0.0.1/",
            URL + "?x=1",
            URL + "#q",
            "https://a@example.org",
            "https://{{start.question}}/",
            "https://example.org:8080",
            "https://api.example.org\\x",
        ):
            with self.assertRaises(ValueError):
                HttpNodeConfig(url=url)
        for fields in (
            {"method": "POST", "retry_count": 1},
            {"retry_count": 4},
            {"body": {}},
            {"headers": {}},
        ):
            with self.assertRaises(ValueError):
                HttpNodeConfig.model_validate({"url": URL, **fields})
        with self.assertRaisesRegex(RuntimeError, "WORKFLOW_HTTP_DOMAINS"):
            replace(
                tests.support.settings(), workflow_http_domains=("*.example.org",)
            ).validate()

    async def test_request_limits_and_structured_response(self):
        def respond(request):
            self.assertEqual(request.url.params["q"], "a&b")
            self.assertEqual(json.loads(request.content), {"x": [True, 2]})
            self.assertNotIn("Cookie", request.headers)
            return httpx2.Response(
                201,
                headers={"Content-Type": "application/json"},
                stream=httpx2.ByteStream(b'{"saved":true}'),
            )

        self.assertEqual(
            await self.request(
                respond, method="POST", params={"q": "a&b"}, body={"x": [True, 2]}
            ),
            (201, {"saved": True}),
        )
        rejected: tuple[dict[str, Any], ...] = (
            {"domains": ()},
            {"params": {"q": {}}},
            {"params": {"q": "x" * 8193}},
            {"body": "x" * 131073, "method": "POST"},
        )
        for kwargs in rejected:
            with self.assertRaises(ValueError):
                await self.request(respond, **kwargs)

    async def test_no_redirect_no_oversize_and_no_raw_errors(self):
        for code, text, headers in (
            (302, b"", {"Location": URL}),
            (500, b"private", {}),
            (200, b"x" * 131073, {}),
            (200, b"bad", {"Content-Encoding": "gzip"}),
            (200, b"bad", {"Content-Type": "application/json"}),
            (200, b"\x00", {}),
            (200, b'["\\u0000"]', {"Content-Type": "application/json"}),
        ):
            with self.assertRaises(WorkflowHttpError) as error:
                await self.request(
                    lambda _: httpx2.Response(
                        code, headers=headers, stream=httpx2.ByteStream(text)
                    )
                )
            self.assertNotIn("private", str(error.exception))
            self.assertEqual(error.exception.transient, code == 500)

    async def test_timeout_only_retries_reads(self):
        def timeout(_):
            raise httpx2.ReadTimeout("private")

        with self.assertRaises(WorkflowHttpError) as error:
            await self.request(timeout)
        self.assertTrue(error.exception.transient)
        with self.assertRaisesRegex(RuntimeError, "outcome is unknown"):
            await self.request(timeout, method="POST")


if __name__ == "__main__":
    unittest.main()
