"""Package a versioned Compose release using already-published image digests."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REGISTRY = "registry.cn-shanghai.aliyuncs.com/ai-studios"
REPOSITORIES = {
    "app": "nexaflow-app",
    "postgres": "nexaflow-postgres",
    "sandbox": "nexaflow-sandbox",
}
VERSION_PATTERN = re.compile(
    r"v(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)"
    r"(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?"
)


def validate_version(version: str) -> None:
    if len(version) > 128 or not VERSION_PATTERN.fullmatch(version):
        raise ValueError("Use a version such as v1.2.3 or v1.2.3-alpha.1.")
    prerelease = version.partition("-")[2]
    if any(
        part.isdigit() and len(part) > 1 and part.startswith("0")
        for part in prerelease.split(".")
    ):
        raise ValueError("Numeric prerelease identifiers must not have leading zeros.")


def render_compose(template: str, version: str, digests: dict[str, str]) -> str:
    """Replace only the three first-party image anchors in the single template."""
    validate_version(version)
    if digests.keys() != REPOSITORIES.keys():
        raise ValueError("Provide app, postgres and sandbox manifest digests.")
    for component, repository in REPOSITORIES.items():
        digest = digests[component]
        if not re.fullmatch(r"sha256:[0-9a-f]{64}", digest):
            raise ValueError(f"Invalid {component} manifest digest.")
        image = f"{REGISTRY}/{repository}:{version}@{digest}"
        pattern = rf"^(  {component}: &[\w-]+ )\S+$"
        template, count = re.subn(
            pattern, lambda match: match[1] + image, template, flags=re.MULTILINE
        )
        if count != 1:
            raise ValueError(f"Expected exactly one {component} image anchor.")
    template = re.sub(r"^# NexaFlow release [^\n]+\n", "", template)
    return f"# NexaFlow release {version}\n{template}"


def write_release(output_dir: Path, content: str) -> None:
    """Write the standalone Compose file and its checksum without overwriting."""
    compose = output_dir / "docker-compose.yml"
    checksums = output_dir / "SHA256SUMS"
    if compose.exists() or checksums.exists():
        raise FileExistsError(
            "Release files already exist; use an empty output directory."
        )
    data = content.encode("utf-8")
    output_dir.mkdir(parents=True, exist_ok=True)
    with compose.open("xb") as stream:
        stream.write(data)
    with checksums.open("x", encoding="utf-8") as stream:
        stream.write(f"{hashlib.sha256(data).hexdigest()}  docker-compose.yml\n")


def verify_images(version: str, digests: dict[str, str]) -> None:
    """Require published tags to match the supplied dual-architecture manifests."""
    for component, repository in REPOSITORIES.items():
        image = f"{REGISTRY}/{repository}:{version}"
        result = subprocess.run(
            [
                "docker",
                "buildx",
                "imagetools",
                "inspect",
                image,
                "--format",
                "{{json .Manifest}}",
            ],
            capture_output=True,
            text=True,
            check=True,
            timeout=60,
        )
        manifest = json.loads(result.stdout)
        platforms = {
            (
                item.get("platform", {}).get("os"),
                item.get("platform", {}).get("architecture"),
            )
            for item in manifest.get("manifests", [])
        }
        if manifest.get("digest") != digests[component]:
            raise ValueError(f"Published {image} does not match the supplied digest.")
        if not {("linux", "amd64"), ("linux", "arm64")}.issubset(platforms):
            raise ValueError(
                f"Published {image} must support linux/amd64 and linux/arm64."
            )


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", required=True)
    for component in REPOSITORIES:
        parser.add_argument(f"--{component}-digest", required=True)
    parser.add_argument("--output-dir", required=True, type=Path)
    args = parser.parse_args(argv)
    try:
        digests = {
            component: getattr(args, f"{component}_digest")
            for component in REPOSITORIES
        }
        content = render_compose(
            (ROOT / "docker-compose.yml").read_text(encoding="utf-8"),
            args.version,
            digests,
        )
        verify_images(args.version, digests)
        write_release(args.output_dir, content)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        parser.error(str(error))
    print(f"Created {args.output_dir / 'docker-compose.yml'} and SHA256SUMS")


if __name__ == "__main__":
    main()
