.PHONY: dev doctor dev-daemon stop dev-sandbox dev-rebuild sandbox-image

dev:
	uv run --python 3.14 python scripts/dev.py

doctor:
	@if command -v uv >/dev/null; then \
		uv run --offline --no-python-downloads --python '>=3.11' python -B scripts/dev.py --doctor; \
	else \
		python3 -B scripts/dev.py --doctor; \
	fi

dev-daemon:
	uv run --python 3.14 python scripts/dev.py --daemon

stop:
	uv run --offline --no-python-downloads --python 3.14 python -B scripts/dev.py --stop

# Compatibility alias for existing development commands.
dev-sandbox: dev

dev-rebuild:
	uv run --python 3.14 python scripts/dev.py --rebuild-images

sandbox-image:
	docker build -f deploy/dockerfiles/sandbox.Dockerfile -t $${OPENSANDBOX_IMAGE:-nexaflow/execution:local} .
