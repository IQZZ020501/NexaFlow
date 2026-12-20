"""The installed capability surface is explicit and independent of credentials."""

from app.domain.tools.integrations.dida_catalog import DIDA_OPERATIONS
from app.domain.tools.integrations.feishu_catalog import FEISHU_OPERATIONS
from app.domain.tools.integrations.github_catalog import GITHUB_OPERATIONS
from app.domain.tools.integrations.mailbox_catalog import MAILBOX_OPERATIONS
from app.domain.tools.integrations.notion_catalog import NOTION_OPERATIONS
from app.domain.tools.integrations.tencent_catalog import TENCENT_OPERATIONS

PROVIDERS = {
    "dida": {"name": "Dida365", "scopes": ["tasks:read", "tasks:write"]},
    "feishu": {"name": "Feishu", "scopes": []},
    "tencent_meeting": {"name": "Tencent Meeting", "scopes": []},
    "github": {"name": "GitHub", "scopes": []},
    "notion": {"name": "Notion", "scopes": []},
    "mailbox": {"name": "Mailbox", "scopes": []},
}


OPERATIONS = {
    "dida": DIDA_OPERATIONS,
    "feishu": FEISHU_OPERATIONS,
    "tencent_meeting": TENCENT_OPERATIONS,
    "github": GITHUB_OPERATIONS,
    "notion": NOTION_OPERATIONS,
    "mailbox": MAILBOX_OPERATIONS,
}
