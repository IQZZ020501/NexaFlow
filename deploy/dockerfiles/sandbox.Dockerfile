# Standalone OpenSandbox guest image. It is built and published separately from the
# NexaFlow API/Worker/frontend image; OpenSandbox creates short-lived guests from it.
FROM ghcr.io/astral-sh/uv:0.14.0@sha256:63f073253f2826c7776cfd6072c08003422c4ada0ed87c7edc734ad2358f2c7f AS uv

FROM node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS node-runtime
WORKDIR /opt/nexaflow/node
COPY sandbox/runtime/node/package*.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund

FROM python:3.14-slim-bookworm@sha256:4d84f2ac464feeb211ba2fdc3e8766446938404b01ab71b16171404119d20b85 AS dependency-builder
WORKDIR /opt/nexaflow
COPY --from=uv /uv /usr/local/bin/uv
COPY sandbox/pyproject.toml sandbox/uv.lock ./
RUN uv sync --no-dev --no-install-project --frozen

FROM python:3.14-slim-bookworm@sha256:4d84f2ac464feeb211ba2fdc3e8766446938404b01ab71b16171404119d20b85
ENV PYTHONDONTWRITEBYTECODE=1 \
    TZ=Asia/Shanghai \
    PYTHONUNBUFFERED=1 \
    PATH=/opt/nexaflow/.venv/bin:$PATH
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        bzip2 \
        ca-certificates \
        curl \
        file \
        fontconfig \
        fonts-liberation2 \
        fonts-noto-cjk \
        git \
        jq \
        libstdc++6 \
        libatomic1 \
        libreoffice-impress \
        libreoffice-writer \
        libreoffice-calc \
        p7zip-full \
        patch \
        ripgrep \
        sqlite3 \
        tree \
        tzdata \
        unzip \
        wget \
        xz-utils \
        yq \
        zip \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 65532 nexaflow \
    && useradd --uid 65532 --gid 65532 --no-create-home nexaflow
WORKDIR /opt/nexaflow
COPY --from=dependency-builder /opt/nexaflow/.venv ./.venv
COPY --from=uv /uv /usr/local/bin/uv
COPY --from=node-runtime /usr/local/bin/node /usr/local/bin/node
COPY --from=node-runtime /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
COPY --from=node-runtime /opt/nexaflow/node ./node
RUN ln -s /usr/local/lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -s /usr/local/lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
    && for tool in tsc tsx pnpm; do ln -s "/opt/nexaflow/node/node_modules/.bin/$tool" "/usr/local/bin/$tool"; done
RUN chmod -R a+rX,a-w /opt/nexaflow
COPY sandbox/runtime ./runtime
COPY sandbox/skills ./skills
# Keep the execution paths used by backend workers and existing image checks.
RUN for script in job command artifact_check self_check; do \
        ln -s "runtime/$script.py" "$script.py"; \
    done \
    && chmod +x runtime/environment.py runtime/preview.py runtime/snapshot.py \
    && ln -s /opt/nexaflow/runtime/environment.py /usr/local/bin/nexaflow-env \
    && ln -s /opt/nexaflow/runtime/preview.py /usr/local/bin/nexaflow-preview \
    && ln -s /opt/nexaflow/runtime/snapshot.py /usr/local/bin/nexaflow-snapshot \
    && chmod -R a+rX,a-w runtime skills
# Check the exact fonts, rendering engines and guides on each release architecture.
USER 65532:65532
RUN --network=none --mount=type=tmpfs,target=/tmp \
    HOME=/tmp OPENBLAS_NUM_THREADS=1 python -I runtime/renderer_checks/design.py
USER root
RUN mkdir -p /skills /tmp/nexaflow-skill /tmp/nexaflow-protocol /tmp/nexaflow-exports \
    && chmod 755 /skills /tmp/nexaflow-skill \
    && chmod 700 /tmp/nexaflow-protocol /tmp/nexaflow-exports
ENTRYPOINT ["tail", "-f", "/dev/null"]
