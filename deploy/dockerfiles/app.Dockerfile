# Application containers do not contain the untrusted execution runtime.
FROM ghcr.io/astral-sh/uv:0.14.0@sha256:63f073253f2826c7776cfd6072c08003422c4ada0ed87c7edc734ad2358f2c7f AS uv

FROM node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS node-runtime
FROM python:3.14-slim-bookworm@sha256:4d84f2ac464feeb211ba2fdc3e8766446938404b01ab71b16171404119d20b85 AS backend-builder
WORKDIR /app
COPY --from=uv /uv /usr/local/bin/uv
COPY backend/pyproject.toml backend/uv.lock ./
COPY backend/packages/extension-api ./packages/extension-api
RUN uv sync --no-dev --frozen

FROM oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 AS frontend-deps
WORKDIR /app
COPY frontend/package.json frontend/bun.lock ./
RUN bun install --frozen-lockfile

FROM oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 AS frontend-builder
WORKDIR /app
COPY --from=frontend-deps /app/node_modules ./node_modules
ARG NEXAFLOW_API_PROXY=http://api:8000
ENV NEXAFLOW_API_PROXY=$NEXAFLOW_API_PROXY \
    NEXT_TELEMETRY_DISABLED=1
COPY frontend/ ./
RUN bun run build

FROM python:3.14-slim-bookworm@sha256:4d84f2ac464feeb211ba2fdc3e8766446938404b01ab71b16171404119d20b85 AS runtime
ENV NODE_ENV=production \
    TZ=Asia/Shanghai \
    NEXT_TELEMETRY_DISABLED=1 \
    PATH=/app/.venv/bin:$PATH
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        libatomic1 \
        libstdc++6 \
        tzdata \
    && rm -rf /var/lib/apt/lists/*

COPY --from=backend-builder /app/.venv /app/.venv
COPY backend/app /app/app
COPY sandbox/skills/documents/SKILL.md /app/app/domain/tools/catalog/guides/documents/SKILL.md
COPY sandbox/skills/pdf/SKILL.md /app/app/domain/tools/catalog/guides/pdf/SKILL.md
COPY sandbox/skills/pptx/SKILL.md /app/app/domain/tools/catalog/guides/pptx/SKILL.md
COPY sandbox/skills/spreadsheets/SKILL.md /app/app/domain/tools/catalog/guides/spreadsheets/SKILL.md
COPY sandbox/skills/skill-creator/SKILL.md /app/app/domain/tools/catalog/guides/skill-creator/SKILL.md
COPY backend/alembic /app/alembic
COPY backend/scripts/worker.py backend/scripts/migrate_object_storage.py backend/scripts/reconcile_model_usage.py backend/scripts/recover_user_password.py /app/scripts/
COPY backend/alembic.ini backend/main.py /app/

COPY frontend/scripts/forwarded-peer.cjs /opt/frontend/forwarded-peer.cjs
COPY --from=frontend-builder /app/.next/standalone /opt/frontend
COPY --from=frontend-builder /app/.next/static /opt/frontend/.next/static
COPY --from=frontend-builder /app/public /opt/frontend/public
COPY --from=node-runtime /usr/local/bin/node /opt/node/bin/node

RUN groupadd --gid 10001 nexaflow \
    && useradd --uid 10001 --gid 10001 --no-create-home --home-dir /tmp nexaflow \
    && chgrp -R nexaflow /app /opt/frontend /opt/node \
    && chmod -R g+rX,o-rwx /app /opt/frontend /opt/node \
    && install -d -o nexaflow -g nexaflow /data/knowledge /opt/frontend/.next/cache

WORKDIR /app
USER 10001:10001
EXPOSE 3000 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--timeout-graceful-shutdown", "8"]
