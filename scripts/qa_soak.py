"""One continuous RC observation window, with a fresh isolated load burst each hour."""

import json
import os
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from pathlib import Path
from threading import Event

from scripts.qa_health import monitor
from scripts.qa_load import stage
from scripts.qa_staging import verify_staging
from scripts.release import REGISTRY, REPOSITORIES, VENDOR_IMAGES


def observe(record, directory):
    project = os.environ["QA_COMPOSE_PROJECT"]
    baseline = verify_staging(project, record)

    def check_services():
        if verify_staging(project, record) != baseline:
            raise RuntimeError("The staging services restarted or changed during observation.")

    with ThreadPoolExecutor(max_workers=1) as pool, ExitStack() as cleanup:
        stopped = Event()
        cleanup.callback(stopped.set)
        watcher = pool.submit(
            monitor,
            os.environ["QA_SITE_URL"],
            86400,
            60,
            directory / "health.json",
            10,
            stopped,
        )
        started = time.monotonic()
        results = []
        for hour in range(24):
            if watcher.done():
                watcher.result()
                raise RuntimeError("Observation window ended before the last scheduled burst.")
            check_services()
            burst = stage(
                f"{REGISTRY}/{REPOSITORIES['postgres']}:{record['version']}",
                VENDOR_IMAGES["redis"],
                8,
                150,
            )
            results.append(burst)
            (directory / "bursts.json").write_text(json.dumps(results))
            print(f"Hour {hour + 1}: isolated p95 {burst['p95_seconds']}s", flush=True)
            try:
                watcher.result(timeout=max(0, started + (hour + 1) * 3600 - time.monotonic()))
            except TimeoutError:
                continue
        watcher.result()
    check_services()


if __name__ == "__main__":
    temp = Path(os.environ["RUNNER_TEMP"])
    observe(json.loads((temp / "candidate/release.json").read_text()), temp / "metrics")
