"""Run independent, bounded Agent + Workflow load stages on disposable services."""

from __future__ import annotations

import argparse
import json
import math
import subprocess
import tempfile
from pathlib import Path

from scripts.qa_containers import port, postgres, service
from scripts.release import ROOT, VENDOR_IMAGES


def validate(result, requests, max_p95):
    p95 = result["latency_seconds"]["p95"]
    if (
        result["submitted"] != requests
        or result["succeeded"] != requests - 2
        or result["cancelled"] != 1
        or result["queue_expired"] != 1
        or result["queue_overflow_http"] != 429
        or result["fair_first_round_workspaces"] != 4
        or result["workers"] != 2
        or result["duplicate_deliveries"] != 8
        or not math.isfinite(p95)
        or not 0 < p95 <= max_p95
    ):
        raise RuntimeError(f"Load gate failed for {requests} submissions.")
    return {"requests": requests, "succeeded": requests - 2, "p95_seconds": p95}


def stage(database, redis, requests, max_p95):
    with (
        tempfile.TemporaryDirectory() as directory,
        postgres(database) as (pg, password),
        service(
            redis,
            options=("-p", "127.0.0.1::6379", "--tmpfs", "/data"),
            ready=("redis-cli", "ping"),
        ) as cache,
    ):
        output = Path(directory) / "load.json"
        result = subprocess.run(
            [
                "uv",
                "run",
                "--locked",
                "python",
                "-m",
                "scripts.harness_load",
                "--database-url",
                f"postgresql+psycopg://nexaflow:{password}@127.0.0.1:{port(pg, '5432/tcp')}/test_qa",
                "--redis-url",
                f"redis://127.0.0.1:{port(cache, '6379/tcp')}/0",
                "--requests",
                str(requests),
                "--output",
                str(output),
            ],
            cwd=ROOT / "backend",
            stdout=subprocess.DEVNULL,
            check=False,
        )
        if result.returncode:
            raise RuntimeError(f"Isolated load harness exited with status {result.returncode}.")
        return validate(json.loads(output.read_text()), requests, max_p95)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", required=True)
    parser.add_argument("--redis", default=VENDOR_IMAGES["redis"])
    parser.add_argument("--requests", nargs="+", type=int, default=[8, 32, 100])
    parser.add_argument("--max-p95", type=float, default=150)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if (
        not 0 < args.max_p95 <= 180
        or len(args.requests) > 10
        or any(not 8 <= count <= 1000 for count in args.requests)
    ):
        parser.error(
            "Provide up to ten stages of 8–1000 requests and a p95 limit up to 180 seconds."
        )
    results = []
    for count in args.requests:
        results.append(stage(args.database, args.redis, count, args.max_p95))
        args.output.write_text(json.dumps(results))
        print(json.dumps(results[-1]), flush=True)


if __name__ == "__main__":
    main()
