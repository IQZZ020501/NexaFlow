FROM debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c AS extension-packages

ARG PG_SEARCH_VERSION=0.28.3

RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl; \
    architecture="$(dpkg --print-architecture)"; \
    case "$architecture" in \
        amd64) checksum="dfe81a2609d311398134829565947b0373a7257c63a94b69797dbd1e134e3551" ;; \
        arm64) checksum="fc9e49445d01e43719d8ed6bcdf3b2921741861f2e03d417dc01ed3c7d6c13e3" ;; \
        *) echo "Unsupported architecture: $architecture" >&2; exit 1 ;; \
    esac; \
    curl -fsSL \
        "https://github.com/paradedb/paradedb/releases/download/v${PG_SEARCH_VERSION}/postgresql-17-pg-search_${PG_SEARCH_VERSION}-1PARADEDB-bookworm_${architecture}.deb" \
        -o /tmp/pg_search.deb; \
    echo "$checksum  /tmp/pg_search.deb" | sha256sum -c -

# Exact package revisions can leave the rolling PGDG index; use its archive.
ARG PGVECTOR_VERSION=1.0.0-1.pgdg12+1

RUN set -eux; \
    architecture="$(dpkg --print-architecture)"; \
    case "$architecture" in \
        amd64) checksum="51ecfc6dd7234418605f8d06fad35741f938899e1f9a136843034e9a5169715e" ;; \
        arm64) checksum="6135f491ea915a6fcd9031938a6d11b8fd1b1c75e2608ecbb27403d28cf527f4" ;; \
        *) echo "Unsupported architecture: $architecture" >&2; exit 1 ;; \
    esac; \
    curl -fsSL \
        "https://apt-archive.postgresql.org/pub/repos/apt/pool/main/p/pgvector/postgresql-17-pgvector_${PGVECTOR_VERSION}_${architecture}.deb" \
        -o /tmp/pgvector.deb; \
    echo "$checksum  /tmp/pgvector.deb" | sha256sum -c -

FROM postgres:17-bookworm@sha256:b05ed042e6779f57c6a9b67eb475035c254a7ac8b6dfb1280491aa5bd83da3b8

ENV TZ=Asia/Shanghai

COPY --from=extension-packages /tmp/pg_search.deb /tmp/pg_search.deb
COPY --from=extension-packages /tmp/pgvector.deb /tmp/pgvector.deb

RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
        /tmp/pgvector.deb \
        /tmp/pg_search.deb; \
    rm -f /tmp/pg_search.deb /tmp/pgvector.deb; \
    rm -rf /var/lib/apt/lists/*

CMD ["postgres", "-c", "shared_preload_libraries=pg_search", "-c", "timezone=Asia/Shanghai", "-c", "log_timezone=Asia/Shanghai", "-c", "log_line_prefix=%m [%p] [%a] [%u@%d] [%r] [%i] ", "-c", "log_min_duration_statement=1000", "-c", "log_parameter_max_length=0", "-c", "log_parameter_max_length_on_error=0"]
