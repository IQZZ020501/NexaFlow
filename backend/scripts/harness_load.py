"""Exercise HTTP -> PostgreSQL/Redis -> two Celery workers -> a local model.

Requires an EMPTY, disposable PostgreSQL database and Redis database on loopback.
Never uses a configured model, the developer's .env services, or paid APIs.
Processes are stopped on exit; database contents remain for inspection.
"""

import argparse
import json
import os
import signal
import socket
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

import httpx
import psycopg
from redis import Redis

ROOT = Path(__file__).resolve().parents[1]
TERMINAL = {"succeeded", "failed", "cancelled"}


def require(condition, detail="Load invariant failed"):
    if not condition:
        raise AssertionError(str(detail))


def wait_until_ready(process, api_port, *, timeout=60):
    deadline = time.monotonic() + timeout
    with httpx.Client(timeout=2, trust_env=False) as client:
        while process.poll() is None and time.monotonic() < deadline:
            try:
                response = client.get(f"http://127.0.0.1:{api_port}/health")
                if response.status_code == 200 and response.json().get("status") == "ok":
                    return
            except httpx.TransportError:
                pass
            time.sleep(0.2)
    raise RuntimeError("The isolated overflow API did not become ready.")


def port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class Provider(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self):
        super().__init__(("127.0.0.1", 0), ProviderHandler)
        self.gate = threading.Event()
        self.gate.set()
        self.lock = threading.Lock()
        self.active = self.maximum = self.requests = 0


class ProviderHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        server = self.server
        if not isinstance(server, Provider):
            raise RuntimeError("Unexpected provider server")
        with server.lock:
            server.active += 1
            server.maximum = max(server.maximum, server.active)
            server.requests += 1
        try:
            if not server.gate.wait(90):
                raise TimeoutError("Load test did not release the provider gate")
            time.sleep(0.12)
            usage = {"prompt_tokens": 30, "completion_tokens": 5, "total_tokens": 35}
            base = {"id": "load-response", "model": "load-model", "created": 1}
            self.send_response(200)
            self.send_header(
                "Content-Type",
                "text/event-stream" if body.get("stream") else "application/json",
            )
            self.end_headers()
            if body.get("stream"):
                for choices, reported in [
                    (
                        [
                            {
                                "index": 0,
                                "delta": {
                                    "role": "assistant",
                                    "content": "Load test complete.",
                                },
                                "finish_reason": None,
                            }
                        ],
                        None,
                    ),
                    ([{"index": 0, "delta": {}, "finish_reason": "stop"}], None),
                    ([], usage),
                ]:
                    event = {
                        **base,
                        "object": "chat.completion.chunk",
                        "choices": choices,
                    }
                    if reported:
                        event["usage"] = reported
                    self.wfile.write(f"data: {json.dumps(event)}\n\n".encode())
                    self.wfile.flush()
                self.wfile.write(b"data: [DONE]\n\n")
            else:
                self.wfile.write(
                    json.dumps(
                        {
                            **base,
                            "object": "chat.completion",
                            "choices": [
                                {
                                    "index": 0,
                                    "message": {
                                        "role": "assistant",
                                        "content": "Load test complete.",
                                    },
                                    "finish_reason": "stop",
                                },
                            ],
                            "usage": usage,
                        }
                    ).encode()
                )
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            with server.lock:
                server.active -= 1


def percentile(values, fraction):
    ordered = sorted(values)
    return round(ordered[min(len(ordered) - 1, int((len(ordered) - 1) * fraction))], 3)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database-url", required=True)
    parser.add_argument("--redis-url", required=True)
    parser.add_argument("--requests", type=int, default=100)
    parser.add_argument("--output", type=Path, required=True)
    options = parser.parse_args()
    database = options.database_url.replace("postgresql+psycopg://", "postgresql://", 1)
    db_url, redis_url = urlsplit(database), urlsplit(options.redis_url)
    for endpoint in (db_url, redis_url):
        if endpoint.hostname not in {"127.0.0.1", "localhost", "::1"}:
            parser.error("Only explicitly isolated loopback services are accepted")
    if db_url.scheme != "postgresql" or "test" not in db_url.path.lower():
        parser.error("Use a disposable PostgreSQL database whose name contains 'test'")
    if not 8 <= options.requests <= 1000:
        parser.error("--requests must be between 8 and 1000")
    redis = Redis.from_url(options.redis_url)
    try:
        if redis.dbsize():
            parser.error(
                "Redis database must be empty; existing keys are never removed"
            )
    finally:
        redis.close()
    with psycopg.connect(database) as connection:
        if connection.execute(
            "SELECT 1 FROM information_schema.tables WHERE table_schema='public' LIMIT 1"
        ).fetchone():
            parser.error(
                "PostgreSQL database must be empty; existing tables are never removed"
            )

    with ExitStack() as stack:
        directory = Path(
            stack.enter_context(TemporaryDirectory(prefix="nexaflow-load-"))
        )
        provider = Provider()
        thread = threading.Thread(target=provider.serve_forever, daemon=True)
        thread.start()
        stack.callback(provider.server_close)
        stack.callback(provider.shutdown)
        stack.callback(provider.gate.set)
        api_port = port()
        env = dict(os.environ)
        env.update(
            {
                "DATABASE_URL": options.database_url,
                "POSTGRES_USER": db_url.username or "",
                "POSTGRES_PASSWORD": db_url.password or "",
                "POSTGRES_DB": db_url.path.lstrip("/"),
                "CELERY_BROKER_URL": options.redis_url,
                "CELERY_TASK_ALWAYS_EAGER": "false",
                "ENVIRONMENT": "test",
                "QDRANT_URL": ":memory:",
                "QDRANT_API_KEY": "",
                "KNOWLEDGE_STORAGE_DIR": str(directory / "uploads"),
                "OBJECT_STORAGE_BACKEND": "local",
                "OPENSANDBOX_API_KEY": "",
                "OPENSANDBOX_HOSTS": "",
                "MODELS_ALLOW_PRIVATE_NETWORKS": "true",
                "NO_PROXY": "*",
                "no_proxy": "*",
                "JWT_SECRET_KEY": "isolated-load-test-jwt-key-32-characters",
                "MODEL_SECRET_KEY": "isolated-load-test-model-key-32-characters",
                "BOOTSTRAP_ADMIN_USERNAME": "load-admin",
                "BOOTSTRAP_ADMIN_EMAIL": "load@example.invalid",
                "BOOTSTRAP_ADMIN_NAME": "Load Test",
                "BOOTSTRAP_ADMIN_PASSWORD": "Initial-Load-Test-1234!",
                "PUBLIC_APP_URL": f"http://127.0.0.1:{api_port}",
                "RUN_CONCURRENCY": "4",
                "RUN_WORKSPACE_CONCURRENCY": "2",
                "RUN_CONSUMER_CONCURRENCY": "2",
                "MODEL_CONCURRENCY": "2",
                "MODEL_GLOBAL_CONCURRENCY": "2",
                "RUN_QUEUE_SIZE": str(options.requests + 8),
                "RUN_WORKSPACE_QUEUE_SIZE": str(options.requests + 4),
                "RUN_QUEUE_WAIT_SECONDS": "180",
                "AGENT_EXECUTOR_LEASE_SECONDS": "30",
                "AGENT_EXECUTOR_HEARTBEAT_SECONDS": "2",
                "MODEL_REQUEST_TIMEOUT_SECONDS": "90",
            }
        )
        migration = subprocess.run(
            [sys.executable, "-m", "alembic", "upgrade", "head"],
            cwd=ROOT,
            env=env,
            capture_output=True,
            text=True,
        )
        if migration.returncode:
            raise RuntimeError(migration.stderr[-4000:])

        def process(name, arguments):
            log = stack.enter_context((directory / f"{name}.log").open("w+"))
            child = subprocess.Popen(
                [sys.executable, *arguments],
                cwd=ROOT,
                env=env,
                stdout=log,
                stderr=subprocess.STDOUT,
                start_new_session=True,
            )

            def stop():
                if child.poll() is None:
                    os.killpg(child.pid, signal.SIGTERM)
                    try:
                        child.wait(timeout=10)
                    except subprocess.TimeoutExpired:
                        os.killpg(child.pid, signal.SIGKILL)
                        child.wait(timeout=5)

            def save_log():
                log.flush()
                destination = options.output.with_suffix(".logs")
                destination.mkdir(parents=True, exist_ok=True)
                (destination / f"{name}.log").write_text(
                    (directory / f"{name}.log").read_text()
                )

            stack.callback(save_log)
            stack.callback(stop)
            return child

        process(
            "api",
            [
                "-m",
                "uvicorn",
                "app.main:app",
                "--host",
                "127.0.0.1",
                "--port",
                str(api_port),
            ],
        )
        client = stack.enter_context(
            httpx.Client(
                base_url=f"http://127.0.0.1:{api_port}", timeout=30, trust_env=False
            )
        )

        def request(method, path, **kwargs):
            response = client.request(method, f"/api/v1{path}", **kwargs)
            if response.status_code >= 400:
                raise AssertionError(
                    f"{method} {path}: {response.status_code} {response.text[:500]}"
                )
            return response.json() if response.content else None

        deadline = time.monotonic() + 30
        while True:
            try:
                login = request(
                    "POST",
                    "/auth/login",
                    json={
                        "username": "load-admin",
                        "password": "Initial-Load-Test-1234!",
                    },
                )
                break
            except httpx.ConnectError:
                if time.monotonic() > deadline:
                    raise RuntimeError(
                        (directory / "api.log").read_text()[-4000:]
                    ) from None
                time.sleep(0.2)
        client.headers["Authorization"] = f"Bearer {login['access_token']}"
        request(
            "POST",
            "/auth/change-password",
            json={
                "current_password": "Initial-Load-Test-1234!",
                "new_password": "Changed-Load-Test-1234!",
            },
        )
        login = request(
            "POST",
            "/auth/login",
            json={"username": "load-admin", "password": "Changed-Load-Test-1234!"},
        )
        client.headers["Authorization"] = f"Bearer {login['access_token']}"
        user_id = request("GET", "/auth/me")["user"]["id"]
        applications = []
        for index in range(4):
            workspace = request(
                "POST",
                "/workspaces",
                json={"name": f"Load {index}", "admin_user_id": user_id},
            )["workspace"]["id"]
            model = request(
                "POST",
                f"/workspaces/{workspace}/models",
                json={
                    "name": "Local load model",
                    "provider": "model_deepseek_provider",
                    "provider_type": "deepseek",
                    "model_type": "LLM",
                    "model_name": "deepseek-chat",
                    "credential": {
                        "api_base": f"http://127.0.0.1:{provider.server_port}",
                        "api_key": "local-test-only",
                    },
                },
            )
            agent = request(
                "POST",
                f"/workspaces/{workspace}/agents",
                json={
                    "name": "Load Agent",
                    "app_type": "workflow" if index % 2 else "agent",
                    "instructions": "Answer directly and briefly.",
                    "model_id": model["id"],
                    "model_parameters": {"max_tokens": 128},
                },
            )
            kind = "workflows" if index % 2 else "agents"
            base = f"/workspaces/{workspace}/{kind}/{agent['id']}"
            if kind == "workflows":
                nodes = [
                    {
                        "id": name,
                        "type": "workflow",
                        "position": {"x": position * 200, "y": 0},
                        "data": {
                            "type": name if name != "model" else "llm",
                            "title": name,
                            "config": config,
                        },
                    }
                    for position, (name, config) in enumerate(
                        [
                            ("start", {}),
                            (
                                "model",
                                {
                                    "prompt": "{{start.question}}",
                                    "model_id": model["id"],
                                },
                            ),
                            ("end", {"outputs": {"result": "{{model.text}}"}}),
                        ]
                    )
                ]
                request(
                    "PUT",
                    f"{base}/definition",
                    json={
                        "expected_revision": request("GET", f"{base}/definition")[
                            "revision"
                        ],
                        "graph": {
                            "nodes": nodes,
                            "edges": [
                                {"id": "first", "source": "start", "target": "model"},
                                {"id": "last", "source": "model", "target": "end"},
                            ],
                            "viewport": {"x": 0, "y": 0, "zoom": 1},
                        },
                    },
                )
            applications.append((workspace, base))
        # Start the overflow API before holding model calls or starting the timer.
        env["RUN_QUEUE_SIZE"] = "1"
        overflow_port = port()
        overflow = process(
            "overflow-api",
            [
                "-m",
                "uvicorn",
                "app.main:app",
                "--host",
                "127.0.0.1",
                "--port",
                str(overflow_port),
            ],
        )
        env["RUN_QUEUE_SIZE"] = str(options.requests + 8)
        wait_until_ready(overflow, overflow_port)
        provider.requests = provider.maximum = 0
        provider.gate.clear()
        for index, queues in enumerate(
            ("agents-legacy,agents-v2", "agents-legacy,agents-v2", "celery")
        ):
            process(
                f"worker-{index}",
                [
                    "-m",
                    "celery",
                    "-A",
                    "app.infra.queue.celery:celery_app",
                    "worker",
                    "--pool=threads",
                    "--concurrency=4",
                    f"--queues={queues}",
                    f"--hostname=load-{index}@%h",
                    "--without-gossip",
                    "--without-mingle",
                    "--without-heartbeat",
                    "--loglevel=info",
                ],
            )

        started = time.monotonic()

        def submit(index):
            workspace, base = applications[index % 4]
            payload = (
                {"question": f"load-case-{index}"}
                if "/workflows/" in base
                else {
                    "goal": f"load-case-{index}",
                    "use_memory": False,
                    "request_id": f"load-{index}",
                }
            )
            response = request("POST", f"{base}/runs", json=payload)
            return {
                "id": response["id"],
                "base": base,
                "workspace": workspace,
                "submitted": time.monotonic(),
            }

        with ThreadPoolExecutor(max_workers=20) as executor:
            runs = list(executor.map(submit, range(options.requests)))
        with psycopg.connect(database, autocommit=True) as connection:
            # A deliberate duplicate transport delivery must not duplicate work.
            from celery import Celery

            broker = Celery("load", broker=options.redis_url)
            for run in runs[:8]:
                broker.send_task(
                    "app.agents.run", args=[run["id"], "unified"], queue="agents-v2"
                )
            queued = connection.execute(
                "SELECT run_id FROM agent_run_states WHERE status IN ('queued','queued_v2') ORDER BY queued_at DESC LIMIT 2"
            ).fetchall()
            require(len(queued) == 2, "Expected two queued test cases")
            cancelled_id, expired_id = queued[0][0], queued[1][0]
            cancelled = next(run for run in runs if run["id"] == cancelled_id)
            request("POST", f"{cancelled['base']}/runs/{cancelled_id}/cancel")
            connection.execute(
                "UPDATE agent_run_states SET queue_deadline_at=CURRENT_TIMESTAMP-INTERVAL '1 second' WHERE run_id=%s",
                [expired_id],
            )
            streams = stack.enter_context(ThreadPoolExecutor(max_workers=2))
            # Release the provider before waiting for SSE observers on failure.
            stack.callback(provider.gate.set)

            def observe(run):
                events = []
                with httpx.Client(
                    base_url=str(client.base_url),
                    headers=dict(client.headers),
                    timeout=180,
                    trust_env=False,
                ) as observer:
                    with observer.stream(
                        "GET", f"/api/v1{run['base']}/runs/{run['id']}/stream"
                    ) as response:
                        require(
                            response.status_code == 200,
                            response.text
                            if response.is_closed
                            else response.status_code,
                        )
                        require(
                            response.headers["content-type"].startswith(
                                "text/event-stream"
                            ),
                            "Expected a Run SSE stream",
                        )
                        for line in response.iter_lines():
                            if line.startswith("event:"):
                                events.append(line.removeprefix("event:").strip())
                require(
                    any(event in {"complete", "error"} for event in events),
                    "Stream ended without a terminal event",
                )
                return {
                    "application": "workflow"
                    if "/workflows/" in run["base"]
                    else "agent",
                    "events": len(events),
                    "waiting": events.count("waiting"),
                }

            observed = [
                streams.submit(
                    observe,
                    next(
                        run
                        for run in runs
                        if ("/workflows/" in run["base"]) == workflow
                        and run["id"] not in {cancelled_id, expired_id}
                    ),
                )
                for workflow in (False, True)
            ]
            response = httpx.post(
                f"http://127.0.0.1:{overflow_port}/api/v1{applications[0][1]}/runs",
                headers=dict(client.headers),
                json={"goal": "overflow-case", "use_memory": False},
                timeout=10,
                trust_env=False,
            )
            require(
                response.status_code == 429 and response.headers.get("Retry-After"),
                response.text,
            )
            os.killpg(overflow.pid, signal.SIGTERM)
            overflow.wait(timeout=10)
            provider.gate.set()
            maxima = {"runs": 0, "workspace": 0, "consumer": 0, "model": 0}
            deadline = time.monotonic() + 180
            states = []
            while time.monotonic() < deadline:
                states = connection.execute(
                    "SELECT run_id, status, last_error FROM agent_run_states"
                ).fetchall()
                samples = connection.execute(
                    "SELECT workspace_id, access_source, consumer_id FROM agent_run_states WHERE status IN ('running','running_v2') AND lease_expires_at>CURRENT_TIMESTAMP"
                ).fetchall()
                maxima["runs"] = max(maxima["runs"], len(samples))
                for dimensions, key in (
                    ([row[0] for row in samples], "workspace"),
                    (samples, "consumer"),
                ):
                    maxima[key] = max(
                        maxima[key],
                        max((dimensions.count(item) for item in dimensions), default=0),
                    )
                occupied = connection.execute(
                    "SELECT count(*) FROM model_usage_reservations WHERE request_expires_at>CURRENT_TIMESTAMP"
                ).fetchone()[0]
                maxima["model"] = max(maxima["model"], occupied)
                if all(row[1] in TERMINAL for row in states):
                    break
                time.sleep(0.1)
            failures = [
                row
                for row in states
                if row[0] not in {cancelled_id, expired_id} and row[1] != "succeeded"
            ]
            require(not failures, f"Incomplete runs: {failures[:5]}")
            by_id = {row[0]: row[1] for row in states}
            require(
                by_id[cancelled_id] == "cancelled" and by_id[expired_id] == "failed",
                by_id,
            )
            require(
                maxima["runs"] <= 4
                and maxima["workspace"] <= 2
                and maxima["consumer"] <= 2,
                maxima,
            )
            require(
                maxima["model"] <= 2 and provider.maximum <= 2,
                (maxima, provider.maximum),
            )
            actual_calls = connection.execute(
                "SELECT count(*) FROM model_usage_reservations"
            ).fetchone()[0]
            require(
                actual_calls == provider.requests, (actual_calls, provider.requests)
            )
            for run_id in (cancelled_id, expired_id):
                require(
                    connection.execute(
                        "SELECT count(*) FROM model_usage_reservations WHERE run_id=%s",
                        [run_id],
                    ).fetchone()[0]
                    == 0,
                    "Cancelled/expired queued Run reached the provider",
                )
            counts = connection.execute(
                "SELECT r.id, a.app_type, count(m.id) FROM agent_runs r JOIN agents a ON a.id=r.agent_id LEFT JOIN model_usage_reservations m ON m.run_id=r.id WHERE r.id NOT IN (%s,%s) GROUP BY r.id,a.app_type",
                [cancelled_id, expired_id],
            ).fetchall()
            require(
                all(
                    1 <= count <= (2 if kind == "agent" else 1)
                    for _, kind, count in counts
                ),
                "Duplicate delivery dispatched a repeated model request",
            )
            first_workspaces = connection.execute(
                "SELECT workspace_id FROM agent_run_states WHERE started_at IS NOT NULL ORDER BY started_at LIMIT 4"
            ).fetchall()
            require(
                len({row[0] for row in first_workspaces}) == 4,
                "One workspace monopolized the first admission round",
            )
            stream_results = [future.result(timeout=10) for future in observed]
            waits = dict(
                connection.execute(
                    "SELECT event->'waiting'->>'reason', count(*) FROM agent_run_events WHERE event->>'type'='waiting' GROUP BY 1"
                ).fetchall()
            )
            timing = connection.execute(
                "SELECT extract(epoch FROM(s.finished_at-r.created_at)), extract(epoch FROM(s.admitted_at-r.created_at)) FROM agent_runs r JOIN agent_run_states s ON s.run_id=r.id WHERE s.status='succeeded'"
            ).fetchall()
            report = {
                "submitted": len(runs),
                "succeeded": len(runs) - 2,
                "cancelled": 1,
                "queue_expired": 1,
                "queue_overflow_http": 429,
                "duplicate_deliveries": 8,
                "workers": 2,
                "streams": stream_results,
                "fair_first_round_workspaces": 4,
                "max_active": {**maxima, "provider": provider.maximum},
                "model_requests": provider.requests,
                "wait_events": {str(key) if key is not None else "cleared": value for key, value in waits.items()},
                "duration_seconds": round(time.monotonic() - started, 3),
                "latency_seconds": {
                    f"p{value}": percentile(
                        [float(row[0]) for row in timing], value / 100
                    )
                    for value in (50, 95, 99)
                },
                "last_admission_seconds": {
                    f"p{value}": percentile(
                        [float(row[1]) for row in timing], value / 100
                    )
                    for value in (50, 95, 99)
                },
                "applications": "Agent and Workflow across four workspaces",
                "scope": "Isolated local fake-model load; not a production capacity benchmark or sandbox test.",
            }
            options.output.parent.mkdir(parents=True, exist_ok=True)
            options.output.write_text(json.dumps(report, indent=2) + "\n")
            print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
