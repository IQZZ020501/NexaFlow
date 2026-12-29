.PHONY: dev migrate worker coverage

HOST ?= 127.0.0.1
PORT ?= 8000
BACKEND_PYTHON := uv run --no-active python

dev:
	$(BACKEND_PYTHON) ../scripts/dev.py --infrastructure-only
	$(MAKE) migrate
	$(BACKEND_PYTHON) scripts/dev.py --host $(HOST) --port $(PORT)

migrate:
	$(BACKEND_PYTHON) -m alembic upgrade head

worker:
	$(BACKEND_PYTHON) scripts/dev_worker.py

coverage:
	$(BACKEND_PYTHON) scripts/coverage.py
