import hashlib
import time

from redis.asyncio import Redis
from redis.exceptions import RedisError

from app.infra.config.settings import Settings
from app.infra.redis_pool import pooled_redis

_SCRIPT = """
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return {count, redis.call('TTL', KEYS[1])}
"""
_client: Redis | None = None


class EnterpriseLoginRateLimitExceeded(Exception):
    def __init__(self, retry_after: int) -> None:
        super().__init__("Enterprise login rate limit exceeded.")
        self.retry_after = retry_after


class EnterpriseLoginRateLimitUnavailable(Exception):
    pass


async def enforce_enterprise_login_rate_limit(
    settings: Settings, source_ip: str | None
) -> None:
    client = _client if _client is not None else pooled_redis(settings.celery_broker_url)
    window_seconds = 60
    window = int(time.time()) // window_seconds
    source = hashlib.sha256((source_ip or "unknown").encode()).hexdigest()
    try:
        count, retry_after = map(
            int,
            await client.eval(
                _SCRIPT,
                1,
                f"nexaflow:enterprise-login-rate:{source}:{window}",
                window_seconds,
            ),
        )
    except (RedisError, OSError, TimeoutError, ValueError) as exc:
        raise EnterpriseLoginRateLimitUnavailable from exc
    if count > 60:
        raise EnterpriseLoginRateLimitExceeded(max(1, retry_after))
