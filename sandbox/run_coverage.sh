#!/usr/bin/env bash
# Coverage of the independent job runtime. Process limits and
# OpenSandbox isolation must also be tested behaviorally, not inferred from coverage.
set -euo pipefail
cd "$(dirname "$0")"

export PYTHONPATH="$(cd .. && pwd)"

uv run --project . python -m coverage run --source=sandbox.runtime --data-file=.coverage.sandbox \
  --omit="$(pwd)/runtime/self_check.py,$(pwd)/runtime/renderer_checks/*" -m sandbox.tests
uv run --project . python -m coverage report --data-file=.coverage.sandbox -m
