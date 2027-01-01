from __future__ import annotations

import hashlib
import io
import json
import os
import subprocess
import tempfile
import tomllib
import unittest
from contextlib import redirect_stderr
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from scripts.release import (
    ROOT,
    VENDOR_IMAGES,
    ghcr_registry,
    main,
    render_compose,
    validate_version,
    verify_images,
    write_release,
)


class ReleaseTests(unittest.TestCase):
    def setUp(self) -> None:
        self.template = (ROOT / "docker-compose.yml").read_text(encoding="utf-8")
        self.digests = {
            "app": "sha256:" + "a" * 64,
            "postgres": "sha256:" + "b" * 64,
            "sandbox": "sha256:" + "c" * 64,
        }

    def test_ghcr_follows_the_repository_owner_and_normalizes_case(self) -> None:
        self.assertEqual(ghcr_registry("Next-Org"), "ghcr.io/next-org")
        for owner in ("", "owner/other", "owner\nregistry=other", "user:tag", ".."):
            with self.subTest(owner=owner), self.assertRaises(ValueError):
                ghcr_registry(owner)

    def test_version_accepts_stable_and_prerelease_docker_tags(self) -> None:
        for version in ("v0.1.0", "v1.2.3-alpha.7", "v1.2.3-rc.1", "v1.2.3-beta"):
            with self.subTest(version=version):
                validate_version(version)

    def test_version_rejects_invalid_semver_and_shell_content(self) -> None:
        for version in (
            "latest",
            "1.2.3",
            "v01.2.3",
            "v1.2",
            "v1.2.3-alpha.01",
            "v1.2.3+build",
            "v1.2.3\n",
            "v1.2.3;echo bad",
            "v1.2.3/other",
            "v1.2.3-" + "a" * 128,
        ):
            with self.subTest(version=version), self.assertRaises(ValueError):
                validate_version(version)

    def test_rendered_release_uses_tags_and_preserves_topology_and_settings(
        self,
    ) -> None:
        content = render_compose(self.template, "v1.2.3-alpha.1", self.digests)
        self.assertNotIn("@sha256:", content)
        self.assertEqual(
            render_compose(content, "v1.2.3-alpha.1", self.digests), content
        )
        configs = []
        for template in (self.template, content):
            result = subprocess.run(
                [
                    "docker",
                    "compose",
                    "--project-directory",
                    str(ROOT),
                    "-f",
                    "-",
                    "config",
                    "--format",
                    "json",
                ],
                input=template,
                capture_output=True,
                text=True,
                check=True,
            )
            config = json.loads(result.stdout)
            self.assertIn("opensandbox", config["services"])
            self.assertEqual(config["x-settings"]["sandbox-api-key"], "")
            images = config["x-images"]
            if template == content:
                owner = os.getenv("GITHUB_REPOSITORY_OWNER", "IQZZ020501").lower()
                for component in self.digests:
                    self.assertEqual(
                        images[component],
                        f"ghcr.io/{owner}/nexaflow-{component}:v1.2.3-alpha.1",
                    )
                for component, image in VENDOR_IMAGES.items():
                    self.assertEqual(images[component], image.partition("@")[0])
            inline = tomllib.loads(config["configs"]["opensandbox"]["content"])
            self.assertEqual(inline["runtime"].pop("execd_image"), images["execd"])
            self.assertEqual(inline["egress"].pop("image"), images["egress"])
            config["configs"]["opensandbox"]["content"] = inline
            for service in config["services"].values():
                for component in images:
                    if service["image"] == images[component]:
                        service["image"] = component
                env = service.get("environment", {})
                if "OPENSANDBOX_IMAGE" in env:
                    self.assertEqual(env["OPENSANDBOX_IMAGE"], images["sandbox"])
                    env["OPENSANDBOX_IMAGE"] = "sandbox"
            del config["x-images"]
            del config["x-app-image"]
            del config["x-backend-environment"]["OPENSANDBOX_IMAGE"]
            configs.append(config)
        self.assertEqual(*configs)

    def test_missing_duplicate_anchors_and_invalid_digests_are_rejected(self) -> None:
        for template in (
            self.template.replace(
                "  sandbox: &sandbox-image", "  missing: &sandbox-image"
            ),
            self.template + "  sandbox: &duplicate registry.example/duplicate:latest\n",
            self.template + "  redis: &duplicate registry.example/duplicate:latest\n",
            self.template.replace('execd_image = "', 'execd_image = "other/'),
            self.template.replace('      image = "', '      image = "other/'),
        ):
            with self.subTest(template=template[-80:]), self.assertRaises(ValueError):
                render_compose(template, "v1.2.3", self.digests)
        for digest in ("latest", "sha256:" + "a" * 63, "sha256:" + "g" * 64):
            with self.subTest(digest=digest), self.assertRaises(ValueError):
                render_compose(self.template, "v1.2.3", self.digests | {"app": digest})
        with self.assertRaises(ValueError):
            render_compose(self.template, "v1.2.3", {"app": self.digests["app"]})

    def test_vendor_images_require_a_version_tag_before_the_digest(self) -> None:
        for ref in ("opensandbox/execd", "opensandbox/execd:latest"):
            with (
                self.subTest(ref=ref),
                patch.dict(VENDOR_IMAGES, execd=f"{ref}@{self.digests['app']}"),
                self.assertRaisesRegex(ValueError, "execd"),
            ):
                render_compose(self.template, "v1.2.3", self.digests)

    def test_release_checksum_matches_utf8_bytes_and_existing_files_are_preserved(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            content = render_compose(self.template, "v1.2.3", self.digests)
            write_release(output, content)
            data = (output / "docker-compose.yml").read_bytes()
            self.assertEqual(data.decode("utf-8"), content)
            self.assertEqual(
                (output / "SHA256SUMS").read_text(encoding="utf-8"),
                f"{hashlib.sha256(data).hexdigest()}  docker-compose.yml\n",
            )
            with self.assertRaises(FileExistsError):
                write_release(output, "replacement")
            self.assertEqual((output / "docker-compose.yml").read_bytes(), data)

    def test_published_images_must_match_digests_and_both_linux_platforms(self) -> None:
        manifests = [
            SimpleNamespace(
                stdout=json.dumps(
                    {
                        "digest": digest,
                        "manifests": [
                            {"platform": {"os": "linux", "architecture": architecture}}
                            for architecture in ("amd64", "arm64")
                        ],
                    }
                )
            )
            for digest in self.digests.values()
        ]
        with patch("scripts.release.subprocess.run", side_effect=manifests) as run:
            verify_images("v1.2.3", self.digests)
            self.assertEqual(run.call_count, 3)
        for manifest in (
            {"digest": "sha256:" + "f" * 64},
            {
                "digest": self.digests["app"],
                "manifests": [{"platform": {"os": "linux", "architecture": "amd64"}}],
            },
        ):
            with (
                self.subTest(manifest=manifest),
                patch(
                    "scripts.release.subprocess.run",
                    return_value=SimpleNamespace(stdout=json.dumps(manifest)),
                ),
                self.assertRaises(ValueError),
            ):
                verify_images("v1.2.3", self.digests)

    def test_cli_invalid_input_creates_no_release_files(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "release"
            with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as error:
                main(
                    [
                        "--version",
                        "latest",
                        "--app-digest",
                        self.digests["app"],
                        "--postgres-digest",
                        self.digests["postgres"],
                        "--sandbox-digest",
                        self.digests["sandbox"],
                        "--output-dir",
                        str(output),
                    ]
                )
            self.assertEqual(error.exception.code, 2)
            self.assertFalse(output.exists())

    def test_cli_registry_failure_creates_no_release_files(self) -> None:
        for failure in (
            subprocess.CalledProcessError(1, ["docker", "buildx"]),
            subprocess.TimeoutExpired(["docker", "buildx"], 60),
        ):
            with (
                self.subTest(failure=type(failure).__name__),
                tempfile.TemporaryDirectory() as directory,
            ):
                output = Path(directory) / "release"
                with (
                    patch("scripts.release.subprocess.run", side_effect=failure),
                    redirect_stderr(io.StringIO()),
                    self.assertRaises(SystemExit) as error,
                ):
                    main(
                        [
                            "--version",
                            "v1.2.3",
                            "--app-digest",
                            self.digests["app"],
                            "--postgres-digest",
                            self.digests["postgres"],
                            "--sandbox-digest",
                            self.digests["sandbox"],
                            "--output-dir",
                            str(output),
                        ]
                    )
                self.assertEqual(error.exception.code, 2)
                self.assertFalse(output.exists())


if __name__ == "__main__":
    unittest.main()
