from fastapi import HTTPException, status


def _has_control_or_whitespace(value: str) -> bool:
    return any(ch.isspace() or ord(ch) < 32 or ord(ch) == 127 for ch in value)


def normalize_email(email: str) -> str:
    email = email.strip().lower()
    if (
        not email
        or _has_control_or_whitespace(email)
        or email.count("@") != 1
        or email.startswith("@")
        or email.endswith("@")
    ):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Invalid email.")
    return email


def normalize_username(username: str) -> str:
    username = username.strip()
    if not username or _has_control_or_whitespace(username):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Invalid username.")
    return username


def normalize_name(name: str) -> str:
    name = name.strip()
    if not name:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Invalid name.")
    return name
