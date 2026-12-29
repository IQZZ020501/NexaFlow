from dataclasses import dataclass, field
from datetime import datetime

from app.entities.defaults import new_id, utc_now


@dataclass(slots=True)
class WeixinChannel:
    connection_id: str
    agent_id: str
    bot_digest: str
    state_ciphertext: str = field(repr=False)
    id: str = field(default_factory=new_id)
    lease_id: str | None = None
    lease_until: datetime = field(default_factory=utc_now)
    last_error: str | None = None
