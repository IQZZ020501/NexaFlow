"""Share Redis pools within each process event loop."""

from redis.asyncio import ConnectionPool, Redis

from app.infra.http_clients import shared_async_http_resource


def pooled_redis(url: str, *, timeout: float = 1) -> Redis:
    pool = shared_async_http_resource(
        f"redis:{timeout}:{url}",
        lambda: ConnectionPool.from_url(
            url,
            decode_responses=True,
            socket_connect_timeout=1,
            socket_timeout=timeout,
        ),
    )
    return Redis(connection_pool=pool)
