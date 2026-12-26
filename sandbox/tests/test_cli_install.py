"""Pinned CLI installation and cache checks. No external downloads or processes."""

import base64
import hashlib
import io
import json
import subprocess
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from sandbox.runtime import cli_install as cli
from sandbox.runtime import job


def _archive(files, kind=tarfile.REGTYPE):
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as archive:
        for name, data in files.items():
            member = tarfile.TarInfo(name)
            member.type = kind
            member.size = len(data)
            archive.addfile(member, io.BytesIO(data))
    return buffer.getvalue()


def _response(data=b"", *, status=200, location=""):
    response = Mock(status=status, length=0)
    response.read.side_effect = io.BytesIO(data).read
    response.getheader.return_value = location
    return response


def _integrity(data):
    return base64.b64encode(hashlib.sha512(data).digest()).decode()


class CliInstallerTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.enterContext(patch.object(cli, "CACHE_FILE", self.root / "cache.tar.gz"))
        self.https = self.enterContext(patch.object(cli.http.client, "HTTPSConnection"))
        self.run = self.enterContext(patch.object(cli.subprocess, "run"))
        self.arch = self.enterContext(
            patch.object(cli.platform, "machine", return_value="x86_64")
        )

    def prepare(self, provider, version, *, install=True, digest=None):
        root = Path(self.enterContext(tempfile.TemporaryDirectory(dir=self.root)))
        return cli.prepare(provider, version, root, install=install, digest=digest)

    def test_feishu_release_redirect_and_verified_offline_reuse(self):
        release = _archive({"bin/lark-cli": b"linux binary", "README": b"unused"})
        self.https.return_value.getresponse.side_effect = [
            _response(
                status=302,
                location="https://release-assets.githubusercontent.com/app?key=value",
            ),
            _response(release),
        ]
        with patch.dict(
            cli._LARK_SHA256, {"amd64": hashlib.sha256(release).hexdigest()}
        ):
            argv, digest = self.prepare("feishu", "1.0.101")
        self.assertEqual(
            [call.args[0] for call in self.https.call_args_list],
            ["github.com", "release-assets.githubusercontent.com"],
        )
        self.assertIn(
            "linux-amd64.tar.gz",
            self.https.return_value.request.call_args_list[0].args[1],
        )
        self.assertEqual(
            self.https.return_value.request.call_args.args[1], "/app?key=value"
        )
        self.assertEqual(self.run.call_args.args[0], [*argv, "--help"])
        self.assertTrue(self.run.call_args.kwargs["check"])
        self.assertEqual(
            digest, hashlib.sha256(cli.CACHE_FILE.read_bytes()).hexdigest()
        )
        cached, actual = self.prepare("feishu", "1.0.101", install=False, digest=digest)
        self.assertEqual(actual, digest)
        self.assertNotEqual(argv, cached)
        self.assertEqual(Path(cached[0]).read_bytes(), b"linux binary")
        self.assertEqual(Path(cached[0]).stat().st_mode & 0o777, 0o700)
        self.assertEqual(list(Path(cached[0]).parent.iterdir()), [Path(cached[0])])
        self.run.assert_called_once()
        self.assertEqual(self.https.call_count, 2)

    def test_tencent_only_extracts_host_binary(self):
        release = _archive(
            {
                "package/dist/tmeet-Linux-x86_64": b"intel",
                "package/dist/tmeet-Linux-ARM64": b"arm",
                "package/dist/tmeet-Darwin-ARM64": b"mac",
            }
        )
        for machine, expected in (("x86_64", b"intel"), ("aarch64", b"arm")):
            with (
                self.subTest(machine=machine),
                patch.object(cli, "_TMEET_SHA512", _integrity(release)),
            ):
                self.arch.return_value = machine
                self.https.return_value.getresponse.return_value = _response(release)
                [executable], _ = self.prepare("tencent_meeting", "1.1.5")
                self.assertEqual(Path(executable).read_bytes(), expected)
                with tarfile.open(cli.CACHE_FILE) as cache:
                    self.assertEqual(cache.getnames(), ["tmeet"])
                cli.CACHE_FILE.unlink()

    def test_github_installs_only_verified_host_binary_and_reuses_offline(self):
        for machine, arch in (("x86_64", "amd64"), ("aarch64", "arm64")):
            with self.subTest(machine=machine):
                self.arch.return_value = machine
                release = _archive(
                    {
                        "bin/gh": b"ignored",
                        f"gh_2.108.0_linux_{arch}/bin/gh": arch.encode(),
                        "README": b"unused",
                    }
                )
                self.https.reset_mock()
                self.https.return_value.getresponse.return_value = _response(release)
                with patch.dict(
                    cli._GH_SHA256, {arch: hashlib.sha256(release).hexdigest()}
                ):
                    [executable], digest = self.prepare("github", "2.108.0")
                self.assertEqual(Path(executable).read_bytes(), arch.encode())
                self.assertEqual(self.run.call_args.args[0], [executable, "--help"])
                with tarfile.open(cli.CACHE_FILE) as cache:
                    self.assertEqual(cache.getnames(), ["gh"])
                [cached], _ = self.prepare(
                    "github", "2.108.0", install=False, digest=digest
                )
                self.assertEqual(Path(cached).read_bytes(), arch.encode())
                self.https.assert_called_once_with("github.com", timeout=20)
                self.assertEqual(
                    self.https.return_value.request.call_args.args,
                    (
                        "GET",
                        f"/cli/cli/releases/download/v2.108.0/gh_2.108.0_linux_{arch}.tar.gz",
                    ),
                )
                cli.CACHE_FILE.unlink()

    def test_github_rejects_tampered_archive(self):
        self.https.return_value.getresponse.return_value = _response(b"modified")
        with self.assertRaisesRegex(ValueError, "vendor checksum"):
            self.prepare("github", "2.108.0")
        self.assertFalse(cli.CACHE_FILE.exists())
        self.run.assert_not_called()

    def test_notion_extracts_only_the_verified_native_binary(self):
        release = _archive(
            {
                "package/bin/ntn": b"wrapper",
                "package/install.cjs": b"script",
                "package/dist/ntn-linux-x64/ntn": b"intel",
                "package/dist/ntn-linux-arm64/ntn": b"arm",
            }
        )
        for machine, expected in (("x86_64", b"intel"), ("aarch64", b"arm")):
            with (
                self.subTest(machine=machine),
                patch.object(cli, "_NTN_SHA256", hashlib.sha256(release).hexdigest()),
            ):
                self.arch.return_value = machine
                self.https.return_value.getresponse.return_value = _response(release)
                [executable], digest = self.prepare("notion", "0.23.38")
                self.assertEqual(Path(executable).read_bytes(), expected)
                self.assertEqual(self.run.call_args.args[0], [executable, "--help"])
                with tarfile.open(cli.CACHE_FILE) as cache:
                    self.assertEqual(cache.getnames(), ["ntn"])
                [cached], _ = self.prepare(
                    "notion", "0.23.38", install=False, digest=digest
                )
                self.assertEqual(Path(cached).read_bytes(), expected)
                cli.CACHE_FILE.unlink()
        self.https.return_value.getresponse.return_value = _response(b"modified")
        with self.assertRaisesRegex(ValueError, "vendor checksum"):
            self.prepare("notion", "0.23.38")

    def test_interrupted_tencent_download_restarts_with_a_clean_file_and_hash(self):
        release = _archive({"package/dist/tmeet-Linux-x86_64": b"linux binary"})
        first = _response()
        first.read.side_effect = [b"partial", ConnectionResetError("private")]
        self.https.return_value.getresponse.side_effect = [first, _response(release)]
        with patch.object(cli, "_TMEET_SHA512", _integrity(release)):
            [executable], _ = self.prepare("tencent_meeting", "1.1.5")
        self.assertEqual(Path(executable).read_bytes(), b"linux binary")
        self.assertEqual(self.https.call_count, 2)
        self.run.assert_called_once()

    def test_install_returns_only_a_bounded_failure_reason(self):
        request = {
            "integration_cli": {
                "provider": "tencent_meeting",
                "version": "1.1.5",
                "action": "install",
            }
        }
        for responses, reason in (
            ([TimeoutError("private"), _response(status=503)], "download"),
            ([_response(status=404)], "download"),
            ([_response(b"untrusted")], "verification"),
        ):
            with self.subTest(reason=reason):
                self.https.reset_mock()
                self.https.return_value.getresponse.side_effect = responses
                self.assertEqual(
                    job.execute(request),
                    {
                        "ok": False,
                        "started": False,
                        "unauthorized": False,
                        "install_error": reason,
                    },
                )
                self.assertEqual(self.https.call_count, len(responses))
                self.assertFalse(cli.CACHE_FILE.exists())
                self.run.assert_not_called()

    def test_truncated_github_asset_restarts_at_the_pinned_release_url(self):
        release = _archive({"lark-cli": b"linux binary"})
        redirect = _response(
            status=302, location="https://release-assets.githubusercontent.com/app"
        )
        truncated = _response(release[:8])
        truncated.length = len(release) - 8
        self.https.return_value.getresponse.side_effect = [
            redirect,
            truncated,
            redirect,
            _response(release),
        ]
        with patch.dict(
            cli._LARK_SHA256, {"amd64": hashlib.sha256(release).hexdigest()}
        ):
            self.prepare("feishu", "1.0.101")
        self.assertEqual(
            [call.args[0] for call in self.https.call_args_list],
            ["github.com", "release-assets.githubusercontent.com"] * 2,
        )
        self.run.assert_called_once()

    def test_dida_installs_checked_package_without_scripts_and_caches_only_modules(
        self,
    ):
        def install(argv, *, cwd, env, **kwargs):
            self.assertEqual(set(env), {"HOME", "PATH"})
            self.assertEqual(kwargs["stdin"], subprocess.DEVNULL)
            if argv[0] == "/usr/local/bin/node":
                self.assertEqual(argv[-1], "--help")
                return
            self.assertEqual(argv[:2], ["/usr/local/bin/npm", "ci"])
            self.assertIn("--ignore-scripts", argv)
            self.assertIn("--no-bin-links", argv)
            self.assertIn("--fetch-retries=1", argv)
            self.assertIn("--registry=https://registry.npmjs.org", argv)
            packages = json.loads((cwd / "package-lock.json").read_text())["packages"]
            self.assertEqual(
                packages["node_modules/@suibiji/dida-cli"]["version"], "0.1.16"
            )
            for name, package in packages.items():
                if name:
                    self.assertTrue(package["integrity"].startswith("sha512-"))
                    self.assertTrue(
                        package["resolved"].startswith("https://registry.npmjs.org/")
                    )
            entry = cwd / cli._DIDA_ENTRY
            entry.parent.mkdir(parents=True)
            entry.write_bytes(b"cli")
            (cwd / "node_modules" / "dep.js").write_bytes(b"dep")
            (cwd / "node_modules" / "link").symlink_to(entry)
            (cwd / "ignored").write_bytes(b"not cached")

        self.run.side_effect = install
        _, digest = self.prepare("dida", "0.1.16")
        self.run.side_effect = None
        argv, _ = self.prepare("dida", "0.1.16", digest=digest)
        self.assertEqual(argv[0], "/usr/local/bin/node")
        self.assertEqual(Path(argv[1]).read_bytes(), b"cli")
        with tarfile.open(cli.CACHE_FILE) as cache:
            self.assertCountEqual(
                cache.getnames(), [cli._DIDA_ENTRY, "node_modules/dep.js"]
            )
        self.https.assert_not_called()
        self.assertEqual(self.run.call_count, 3)

    def test_redirect_and_download_limits(self):
        for status, target in (
            (302, "http://release-assets.githubusercontent.com/file"),
            (302, "https://other.invalid/file"),
            (404, ""),
        ):
            with self.subTest(status=status, target=target):
                self.https.return_value.getresponse.return_value = _response(
                    status=status, location=target
                )
                with self.assertRaises(ValueError):
                    self.prepare("feishu", "1.0.101")
        self.assertEqual(self.https.call_count, 3)
        self.https.return_value.getresponse.return_value = _response(b"too big")
        with (
            patch.object(cli, "MAX_DOWNLOAD", 1),
            self.assertRaisesRegex(ValueError, "too large"),
        ):
            self.prepare("tencent_meeting", "1.1.5")
        self.run.assert_not_called()

    def test_missing_unapproved_or_tampered_installations_fail_before_execution(self):
        for provider, version in (("unknown", "1"), ("feishu", "latest")):
            with self.assertRaises(ValueError):
                self.prepare(provider, version)
        with self.assertRaisesRegex(ValueError, "required"):
            self.prepare("dida", "0.1.16", install=False)
        cli.CACHE_FILE.write_bytes(b"invalid tar")
        with self.assertRaisesRegex(ValueError, "checksum"):
            self.prepare("feishu", "1.0.101", digest="0" * 64)
        self.https.assert_not_called()
        self.https.return_value.getresponse.return_value = _response(b"tampered")
        with self.assertRaisesRegex(ValueError, "vendor checksum"):
            self.prepare("tencent_meeting", "1.1.5")
        self.run.assert_not_called()

    def test_invalid_cached_members_and_size_limits(self):
        def verify(blob):
            cli.CACHE_FILE.write_bytes(blob)
            digest = hashlib.sha256(blob).hexdigest()
            with self.assertRaises(ValueError):
                self.prepare("feishu", "1.0.101", digest=digest)

        for name in ("../lark-cli", "/absolute", "unexpected", "bad\\path", "a" * 256):
            with self.subTest(name=name):
                verify(_archive({name: b"x"}))
        for kind in (tarfile.SYMTYPE, tarfile.LNKTYPE, tarfile.FIFOTYPE):
            with self.subTest(kind=kind):
                verify(_archive({"lark-cli": b""}, kind))
        verify(_archive({}))
        for limit in ("MAX_FILES", "MAX_UNPACKED", "MAX_CACHE"):
            with self.subTest(limit=limit), patch.object(cli, limit, 0):
                verify(_archive({"lark-cli": b"x"}))
        self.run.assert_not_called()
        self.https.assert_not_called()

    def test_help_failure_does_not_publish_a_cache(self):
        self.run.side_effect = subprocess.CalledProcessError(1, "tmeet")
        release = _archive({"package/dist/tmeet-Linux-x86_64": b"bad binary"})
        self.https.return_value.getresponse.return_value = _response(release)
        with (
            patch.object(cli, "_TMEET_SHA512", _integrity(release)),
            self.assertRaises(subprocess.CalledProcessError),
        ):
            self.prepare("tencent_meeting", "1.1.5")
        self.assertFalse(cli.CACHE_FILE.exists())

    def test_download_ssl_error_archive_dir_dida_boundary_cache_limits_and_arch(self):
        import ssl

        # SSL error converts to DownloadError immediately without retry
        self.https.return_value.getresponse.side_effect = ssl.SSLError("tls failure")
        with self.assertRaisesRegex(cli.DownloadError, "CLI download failed"):
            self.prepare("tencent_meeting", "1.1.5")
        self.https.return_value.getresponse.side_effect = None

        # Unsupported architecture
        self.arch.return_value = "riscv64"
        with self.assertRaisesRegex(ValueError, "Unsupported CLI architecture"):
            cli._arch()
        self.arch.return_value = "x86_64"

        # Directory entries in tarballs are skipped cleanly
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w:gz") as archive:
            dir_info = tarfile.TarInfo("bin")
            dir_info.type = tarfile.DIRTYPE
            archive.addfile(dir_info)
            file_info = tarfile.TarInfo("bin/lark-cli")
            file_info.size = 3
            archive.addfile(file_info, io.BytesIO(b"bin"))
        release = buf.getvalue()
        self.https.return_value.getresponse.return_value = _response(release)
        with patch.dict(
            cli._LARK_SHA256, {"amd64": hashlib.sha256(release).hexdigest()}
        ):
            [executable], _ = self.prepare("feishu", "1.0.101")
        self.assertEqual(Path(executable).read_bytes(), b"bin")
        cli.CACHE_FILE.unlink()

        # Cached dida archive with file outside node_modules is rejected
        bad_dida = _archive({"outside.js": b"x"})
        cli.CACHE_FILE.write_bytes(bad_dida)
        with self.assertRaisesRegex(ValueError, "Invalid CLI dependency"):
            self.prepare("dida", "0.1.16", digest=hashlib.sha256(bad_dida).hexdigest())
        cli.CACHE_FILE.unlink()

        # _cache rejects hardlinks, unpacked size/file count limits, and MAX_CACHE
        app = self.root / "cache_edge"
        (app / "node_modules").mkdir(parents=True)
        entry = app / cli._DIDA_ENTRY
        entry.parent.mkdir(parents=True)
        entry.write_bytes(b"hello world")
        (app / "node_modules/hardlink.js").hardlink_to(entry)
        with self.assertRaisesRegex(ValueError, "Invalid installed CLI file"):
            cli._cache(app, cli._DIDA_ENTRY)
        cli.CACHE_FILE.unlink(missing_ok=True)
        (app / "node_modules/hardlink.js").unlink()

        with (
            patch.object(cli, "MAX_UNPACKED", 1),
            self.assertRaisesRegex(ValueError, "installation too large"),
        ):
            cli._cache(app, cli._DIDA_ENTRY)
        cli.CACHE_FILE.unlink(missing_ok=True)

        with (
            patch.object(cli, "MAX_CACHE", 1),
            self.assertRaisesRegex(ValueError, "cache too large"),
        ):
            cli._cache(app, cli._DIDA_ENTRY)
        cli.CACHE_FILE.unlink(missing_ok=True)
