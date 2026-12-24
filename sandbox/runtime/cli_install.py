"""Prepare one pinned CLI in a fresh integration guest, before staging credentials."""

import base64
import hashlib
import http.client
import platform
import shutil
import socket
import ssl
import stat
import subprocess
import tarfile
from pathlib import Path, PurePosixPath
from urllib.parse import urlsplit

CACHE_FILE = Path("/tmp/nexaflow-cli.tar.gz")
MAX_CACHE = 40 * 1024 * 1024
MAX_DOWNLOAD = 55 * 1024 * 1024  # Vendor archives may contain several platforms.
MAX_UNPACKED = 128 * 1024 * 1024
MAX_FILES = 4096
_VERSIONS = {
    "feishu": "1.0.101",
    "tencent_meeting": "1.1.5",
    "dida": "0.1.16",
    "github": "2.108.0",
    "notion": "0.23.38",
}
_NTN_SHA256 = "85a337d9640f9dcef20e21ada90f6651764238ccdb69619c9b1e893ce205bc4f"
_GH_SHA256 = {
    "amd64": "09e70fd99387e52be0194131aafbac111d3404970ccc0a936f77654bba5f691e",
    "arm64": "46bb1b078dc84ce817b6a14dc1eeb3e1d7c7e6c16f61a84b73ed8a2f4466df02",
}
_LARK_SHA256 = {
    "amd64": "39bdfb5e290bd81061117b66d994f2cdf160a23139ee7bb2e01301c4e3253334",
    "arm64": "0d464632c2ab595c454de36f42f0d85d7e2f26dbc5254cd863effaabc0fcba8a",
}
_TMEET_SHA512 = "JNjePhAxcJOvkXCd2PJk5jI/jGfevVlcH0mC1cXiMXSABKqiU2VeCbZr6P38K2zJd074vWigkPh6canHEV+9KQ=="
_DIDA_ENTRY = "node_modules/@suibiji/dida-cli/dist/index.js"
_REDIRECT_HOST = "release-assets.githubusercontent.com"


class DownloadError(ValueError):
    """A vendor request failed before the archive could be verified."""


def _download(url, expected, target):
    # Only a pinned, credential-free GET may be repeated. Start over at the
    # original URL so GitHub issues a fresh redirect and no partial bytes survive.
    with target.open("xb") as output:
        for attempt in range(2):
            try:
                _fetch(url, expected, output)
                return
            except (
                ConnectionError,
                TimeoutError,
                http.client.IncompleteRead,
                socket.gaierror,
            ) as exc:
                if attempt or (
                    isinstance(exc, socket.gaierror) and exc.errno != socket.EAI_AGAIN
                ):
                    raise DownloadError("CLI download interrupted.") from exc
                output.seek(0)
                output.truncate()
            except (ssl.SSLError, http.client.HTTPException) as exc:
                raise DownloadError("CLI download failed.") from exc


def _fetch(url, expected, output):
    checksum = hashlib.sha256() if len(expected) == 32 else hashlib.sha512()
    for attempt in range(2):
        parts = urlsplit(url)
        allowed = {_REDIRECT_HOST} if attempt else {"registry.npmjs.org", "github.com"}
        if parts.scheme != "https" or parts.netloc not in allowed:
            raise ValueError("Unapproved CLI download location.")
        connection = http.client.HTTPSConnection(parts.netloc, timeout=20)
        try:
            path = parts.path + ("?" + parts.query if parts.query else "")
            connection.request("GET", path, headers={"User-Agent": "NexaFlow"})
            response = connection.getresponse()
            if parts.netloc == "github.com" and response.status in (
                301,
                302,
                303,
                307,
                308,
            ):
                url = response.getheader("Location", "")
                continue
            if response.status in {408, 502, 503, 504}:
                raise ConnectionError("Temporary CLI download failure.")
            if response.status != 200:
                raise DownloadError("CLI download failed.")
            while chunk := response.read(256 * 1024):
                if output.tell() + len(chunk) > MAX_DOWNLOAD:
                    raise ValueError("CLI download too large.")
                checksum.update(chunk)
                output.write(chunk)
            # HTTPResponse.read(size) can return EOF on a truncated response.
            if response.length:
                raise http.client.IncompleteRead(b"", response.length)
            if checksum.digest() != expected:
                raise ValueError("CLI vendor checksum mismatch.")
            return
        finally:
            connection.close()


def _safe_path(name):
    relative = PurePosixPath(name)
    if (
        relative.is_absolute()
        or ".." in relative.parts
        or "\\" in name
        or len(name) > 512
        or len(relative.parts) > 24
        or any(len(part.encode()) > 255 for part in relative.parts)
    ):
        raise ValueError("Invalid CLI archive path.")
    return relative


def _extract(stream, app, entry, *, vendor=False):
    """Ignore vendor metadata. Never materialize directory links or special files."""
    total = 0
    vendor_path = None
    if vendor and entry == "gh":
        vendor_path = f"{_github_package()}/bin/gh"
    elif vendor and entry == "ntn":
        arch = "x64" if _arch() == "amd64" else "arm64"
        vendor_path = f"package/dist/ntn-linux-{arch}/ntn"
    elif vendor and entry == "tmeet":
        vendor_path = _tmeet_path()
    with tarfile.open(fileobj=stream, mode="r|gz") as archive:
        for count, member in enumerate(archive, 1):
            total += member.size
            if count > MAX_FILES or total > MAX_UNPACKED or member.size < 0:
                raise ValueError("CLI archive too large.")
            relative = _safe_path(member.name)
            if member.isdir():
                continue
            if not member.isfile() or member.issparse() or not relative.parts:
                raise ValueError("Invalid CLI archive member.")
            if vendor:
                if entry == "lark-cli" and relative.name != entry:
                    continue
                if vendor_path and member.name != vendor_path:
                    continue
                relative = PurePosixPath(entry)
            elif entry == _DIDA_ENTRY:
                if relative.parts[0] != "node_modules":
                    raise ValueError("Invalid CLI dependency.")
            elif relative.as_posix() != entry:
                raise ValueError("Unexpected CLI executable.")
            path = app / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            with archive.extractfile(member) as source, path.open("xb") as output:
                shutil.copyfileobj(source, output)
            path.chmod(0o600 if entry == _DIDA_ENTRY else 0o700)


def _cache(app, entry):
    files = (app / "node_modules").rglob("*") if entry == _DIDA_ENTRY else [app / entry]
    total = 0
    with (
        CACHE_FILE.open("xb") as output,
        tarfile.open(fileobj=output, mode="w:gz", compresslevel=3) as archive,
    ):
        for count, path in enumerate(files, 1):
            info = path.lstat()
            if stat.S_ISLNK(info.st_mode) or stat.S_ISDIR(info.st_mode):
                continue
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                raise ValueError("Invalid installed CLI file.")
            total += info.st_size
            if count > MAX_FILES or total > MAX_UNPACKED:
                raise ValueError("CLI installation too large.")
            relative = _safe_path(path.relative_to(app).as_posix())
            member = tarfile.TarInfo(relative.as_posix())
            member.size = info.st_size
            with path.open("rb") as source:
                archive.addfile(member, source)
            if output.tell() > MAX_CACHE:
                raise ValueError("CLI cache too large.")


def _verify_cache(app, entry, digest):
    info = CACHE_FILE.lstat()
    if (
        not stat.S_ISREG(info.st_mode)
        or info.st_nlink != 1
        or not 0 < info.st_size <= MAX_CACHE
    ):
        raise ValueError("Invalid CLI cache file.")
    with CACHE_FILE.open("rb") as stream:
        actual = hashlib.file_digest(stream, "sha256").hexdigest()
        if digest is not None:
            if actual != digest:
                raise ValueError("CLI cache checksum mismatch.")
            stream.seek(0)
            _extract(stream, app, entry)
    return actual


def _arch():
    machine = platform.machine().lower()
    if machine in ("x86_64", "amd64"):
        return "amd64"
    if machine in ("aarch64", "arm64"):
        return "arm64"
    raise ValueError("Unsupported CLI architecture.")


def _tmeet_path():
    suffix = "x86_64" if _arch() == "amd64" else "ARM64"
    return f"package/dist/tmeet-Linux-{suffix}"


def _github_package():
    return f"gh_{_VERSIONS['github']}_linux_{_arch()}"


def _run(argv, cwd, home, timeout):
    subprocess.run(
        argv,
        cwd=cwd,
        env={"HOME": str(home), "PATH": "/usr/local/bin:/usr/bin:/bin"},
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        timeout=timeout,
        check=True,
    )


def _install(provider, app, entry):
    source = app.parent / "vendor.tgz"
    if provider == "dida":
        # Only the dependency lock ships with the image. npm verifies each
        # tarball's integrity before extracting it into this temporary guest.
        for name in ("package.json", "package-lock.json"):
            shutil.copyfile(Path(__file__).parent / "dida" / name, app / name)
        _run(
            [
                "/usr/local/bin/npm",
                "ci",
                "--prefix",
                str(app),
                "--ignore-scripts",
                "--no-audit",
                "--no-fund",
                "--no-bin-links",
                "--omit=dev",
                "--registry=https://registry.npmjs.org",
                "--fetch-retries=1",
                "--fetch-retry-mintimeout=1000",
            ],
            app,
            app.parent,
            60,
        )
        return
    if provider == "feishu":
        version = _VERSIONS[provider]
        arch = _arch()
        _download(
            f"https://github.com/larksuite/cli/releases/download/v{version}/lark-cli-{version}-linux-{arch}.tar.gz",
            bytes.fromhex(_LARK_SHA256[arch]),
            source,
        )
    elif provider == "github":
        _download(
            f"https://github.com/cli/cli/releases/download/v{_VERSIONS['github']}/{_github_package()}.tar.gz",
            bytes.fromhex(_GH_SHA256[_arch()]),
            source,
        )
    elif provider == "notion":
        _download(
            f"https://registry.npmjs.org/ntn/-/ntn-{_VERSIONS['notion']}.tgz",
            bytes.fromhex(_NTN_SHA256),
            source,
        )
    else:
        _download(
            f"https://registry.npmjs.org/@tencentcloud/tmeet/-/tmeet-{_VERSIONS[provider]}.tgz",
            base64.b64decode(_TMEET_SHA512),
            source,
        )
    with source.open("rb") as stream:
        _extract(stream, app, entry, vendor=True)


def prepare(
    provider: str, version: str, root: Path, *, install: bool, digest: str | None
) -> tuple[list[str], str]:
    """Restore a trusted cache or acquire a pinned release only on explicit install."""
    if provider not in _VERSIONS or version != _VERSIONS[provider]:
        raise ValueError("Unsupported CLI release.")
    if digest is None and install is not True:
        raise ValueError("CLI installation required.")
    entry = {
        "feishu": "lark-cli",
        "tencent_meeting": "tmeet",
        "dida": _DIDA_ENTRY,
        "github": "gh",
        "notion": "ntn",
    }[provider]
    app = root.resolve() / "app"
    app.mkdir(mode=0o700)
    if digest is None:
        _install(provider, app, entry)
    else:
        digest = _verify_cache(app, entry, digest)
    executable = app / entry
    if (
        not executable.is_file()
        or executable.resolve() != executable
        or not executable.stat().st_size
    ):
        raise ValueError("Missing CLI executable.")
    argv = [str(executable)]
    if provider == "dida":
        argv.insert(0, "/usr/local/bin/node")
    if install:
        _run([*argv, "--help"], app, app.parent, 10)
    if digest is None:
        _cache(app, entry)
        digest = _verify_cache(app, entry, None)
    return argv, digest
