"""Bounded OAuth transport; providers never receive business-host credentials."""


class OAuthExchangeError(RuntimeError):
    def __init__(
        self, message: str, *, code: str | None = None, retryable: bool = False
    ) -> None:
        super().__init__(message)
        self.code = code
        self.retryable = retryable


async def validate_oauth_endpoint(url, *, allow_private=False):
    from app.adapters.oauth.client import validate_endpoint

    return await validate_endpoint(url, allow_private=allow_private)


async def oauth_post(
    url,
    data,
    *,
    client_auth="none",
    client_id="",
    client_secret="",
    allow_private=False,
):
    from app.adapters.oauth.client import post

    return await post(
        url,
        data,
        client_auth=client_auth,
        client_id=client_id,
        client_secret=client_secret,
        allow_private=allow_private,
    )
