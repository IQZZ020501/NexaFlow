"""Disposable Docker services for release tests. Never use a configured database."""

from __future__ import annotations

import os
import secrets
import subprocess
import time
from contextlib import contextmanager


def docker(*args, env=None, data=None, timeout=180):
    return subprocess.run(
        ["docker", *args],
        env=env,
        input=data,
        stdout=subprocess.PIPE,
        timeout=timeout,
        check=True,
    ).stdout


@contextmanager
def service(image, *, options=(), env=None, ready, command=()):
    if not image or image.startswith("-"):
        raise ValueError("Invalid fixture image")
    container = (
        docker(
            "run",
            "--rm",
            "-d",
            "--pull=never",
            *options,
            image,
            *command,
            env=env,
        )
        .decode()
        .strip()
    )
    try:
        for _ in range(60):
            try:
                docker("exec", container, *ready, timeout=5)
                break
            except subprocess.CalledProcessError:
                time.sleep(1)
        else:
            raise TimeoutError("Test container did not become ready")
        yield container
    finally:
        docker("stop", "--time", "10", container)


def port(container, internal):
    host, _, number = docker("port", container, internal).decode().strip().rpartition(":")
    if host != "127.0.0.1" or not number.isdigit():
        raise ValueError("Test service is not on loopback")
    return number


@contextmanager
def postgres(image, *, network=None, alias="db"):
    password = secrets.token_hex(24)
    location = (
        ("--network", network, "--network-alias", alias) if network else ("-p", "127.0.0.1::5432")
    )
    with service(
        image,
        options=(
            *location,
            "--tmpfs",
            "/var/lib/postgresql/data:rw,size=1g",
            "-e",
            "POSTGRES_USER=nexaflow",
            "-e",
            "POSTGRES_DB=test_qa",
            "-e",
            "POSTGRES_PASSWORD",
        ),
        env={**os.environ, "POSTGRES_PASSWORD": password},
        ready=("pg_isready", "-h", "127.0.0.1", "-U", "nexaflow", "-d", "test_qa"),
    ) as container:
        yield container, password
