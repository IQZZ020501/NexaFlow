"""Release policy and immutable source / image / qualification evidence."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import tempfile
from pathlib import Path

from scripts.release import (
    REGISTRY,
    REPOSITORIES,
    ROOT,
    render_compose,
    validate_version,
    verify_images,
)


def validate_request(version, candidate="", quality_run=""):
    validate_version(version)
    if "-" in version:
        if (
            candidate
            or quality_run
            or not re.fullmatch(r".+?-(alpha|beta|rc)\.[1-9][0-9]*", version)
        ):
            raise ValueError("Build a numbered alpha, beta or rc with no promotion inputs.")
    elif not re.fullmatch(re.escape(version) + r"-rc\.[1-9][0-9]*", candidate) or not re.fullmatch(
        r"[1-9][0-9]*", quality_run
    ):
        raise ValueError("Stable releases need the matching RC version and qualification run ID.")


def require_unused_tags(version):
    validate_version(version)
    for name in REPOSITORIES.values():
        reference = f"{REGISTRY}/{name}:{version}"
        result = subprocess.run(
            ["docker", "buildx", "imagetools", "inspect", reference],
            capture_output=True,
            text=True,
            check=False,
            timeout=60,
        )
        if result.returncode == 0:
            raise ValueError(f"{reference} already exists. Choose a new version.")
        # Registry login, TLS and transport failures do not prove absence.
        if not re.search(
            r"manifest unknown|manifest_unknown|" + re.escape(reference) + r": not found",
            result.stderr,
            re.IGNORECASE,
        ):
            raise RuntimeError(f"Cannot establish whether {reference} is unused.")


def checksum(content):
    return hashlib.sha256(content.encode()).hexdigest()


def manifest(version, source, digests, run_id):
    validate_version(version)
    if not re.fullmatch(r"[a-f0-9]{40}", source) or not re.fullmatch(r"[1-9][0-9]*", str(run_id)):
        raise ValueError("Invalid source revision or build run.")
    compose = render_compose((ROOT / "docker-compose.yml").read_text(), version, digests)
    return {
        "version": version,
        "source": source,
        "digests": digests,
        "compose_sha256": checksum(compose),
        "release_run": str(run_id),
    }


def evidence(record, run_id):
    return {
        "candidate": record["version"],
        "source": record["source"],
        "manifest_sha256": checksum(json.dumps(record, sort_keys=True)),
        "quality_run": str(run_id),
    }


def require_run(run_id, workflow, sha):
    result = subprocess.run(
        ["gh", "api", f"repos/{{owner}}/{{repo}}/actions/runs/{run_id}"],
        check=True,
        capture_output=True,
        text=True,
        timeout=30,
    )
    run = json.loads(result.stdout)
    if (
        run["path"] != f".github/workflows/{workflow}.yml"
        or run["head_branch"] != "main"
        or run["head_sha"] != sha
        or run["event"] != "workflow_dispatch"
        or run["conclusion"] != "success"
    ):
        raise ValueError("Evidence must come from the expected successful manual workflow on main.")


def verify_candidate(candidate, record):
    validate_version(candidate)
    if not re.fullmatch(r"v\d+\.\d+\.\d+-rc\.[1-9]\d*", candidate):
        raise ValueError("A numbered release candidate is required.")
    source = record["source"]
    if manifest(candidate, source, record["digests"], record["release_run"]) != record:
        raise ValueError("Candidate manifest or deployment template mismatch.")
    tag = subprocess.check_output(
        ["git", "rev-parse", "--verify", f"refs/tags/{candidate}^{{commit}}"], text=True
    ).strip()
    if tag != source:
        raise ValueError("The tag and recorded candidate source differ.")
    # Allow the asset-sync PR only. Re-rendering above also verifies the template.
    subprocess.run(["git", "merge-base", "--is-ancestor", source, "HEAD"], check=True)
    subprocess.run(
        ["git", "diff", "--quiet", source, "HEAD", "--", ".", ":(exclude)docker-compose.yml"],
        check=True,
    )
    require_run(record["release_run"], "release", source)
    # Release attachments can be edited. The original build artifact must agree.
    with tempfile.TemporaryDirectory() as directory:
        subprocess.run(
            [
                "gh",
                "run",
                "download",
                record["release_run"],
                "-n",
                "release-manifest",
                "-D",
                directory,
            ],
            check=True,
            timeout=90,
        )
        if json.loads((Path(directory) / "release.json").read_text()) != record:
            raise ValueError("The Release does not match the original build artifact.")
    verify_images(candidate, record["digests"])


def require_metrics(directory):
    def read(name):
        return json.loads((directory / f"{name}.json").read_text())

    live, visual, health = read("live"), read("visual"), read("health")
    loads, bursts = read("load"), read("bursts")
    dataset = json.loads((ROOT / "docs/AGENT_EVALUATION_CASES.json").read_text())
    cases = dataset["cases"]
    checks, failures = health["checks"], health["failures"]
    if (
        live["passed"] is not True
        or live["pass_rate"] != 1
        or live["file_pass_rate"] != 1
        or live["samples"] != len(cases)
        or type(live["tokens"]) is not int
        or live["tokens"] <= 0
        or live["executed_turns"] != sum(1 + len(case.get("follow_ups", [])) for case in cases)
        or set(visual) != {"pptx", "xlsx", "docx", "pdf"}
        or any(result["passed"] is not True for result in visual.values())
        or [stage["requests"] for stage in loads] != [8, 32, 100]
        or len(bursts) != 24
        or any(stage["requests"] != 8 for stage in bursts)
        or any(
            stage["succeeded"] != stage["requests"] - 2 or not 0 < stage["p95_seconds"] <= 150
            for stage in [*loads, *bursts]
        )
        or type(health["elapsed_seconds"]) is not int
        or health["elapsed_seconds"] < 86400
        or type(checks) is not int
        or checks < 1440
        or type(failures) is not int
        or not 0 <= failures <= checks * 0.001
        or health["availability"] != round(1 - failures / checks, 6)
        or not 0.999 <= health["availability"] <= 1
    ):
        raise ValueError("Incomplete or unsuccessful RC qualification measurements.")


def verify_qualification(record, proof, run_id, head):
    if proof != evidence(record, run_id):
        raise ValueError("Qualification did not pass for these exact candidate images.")
    require_run(run_id, "quality", head)


def promote(version, digests):
    validate_version(version)
    if "-" in version:
        raise ValueError("Only promote to stable tags.")
    render_compose((ROOT / "docker-compose.yml").read_text(), version, digests)
    require_unused_tags(version)
    for component, name in REPOSITORIES.items():
        repository = f"{REGISTRY}/{name}"
        subprocess.run(
            [
                "docker",
                "buildx",
                "imagetools",
                "create",
                "--tag",
                f"{repository}:{version}",
                f"{repository}@{digests[component]}",
            ],
            check=True,
            timeout=180,
        )
    verify_images(version, digests)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "action", choices=("plan", "available", "candidate", "promote", "record", "qualify")
    )
    args = parser.parse_args()
    version = os.getenv("RELEASE_VERSION", "")
    candidate = os.getenv("CANDIDATE", "")
    quality_run = os.getenv("QUALITY_RUN", "")
    directory = Path(os.environ["RUNNER_TEMP"])
    if args.action == "plan":
        validate_request(version, candidate, quality_run)
    elif args.action == "available":
        require_unused_tags(version)
    elif args.action == "record":
        digests = {name: os.environ[f"{name.upper()}_DIGEST"] for name in REPOSITORIES}
        record = manifest(version, os.environ["SOURCE_SHA"], digests, os.environ["GITHUB_RUN_ID"])
        asset = directory / "nexaflow-release"
        if checksum((asset / "docker-compose.yml").read_text()) != record["compose_sha256"]:
            raise ValueError("Release asset mismatch.")
        with (asset / "release.json").open("x") as stream:
            json.dump(record, stream, sort_keys=True, indent=2)
            stream.write("\n")
    else:
        record = json.loads((directory / "candidate/release.json").read_text())
        if args.action == "qualify":
            require_metrics(directory / "metrics")
            proof = evidence(record, os.environ["GITHUB_RUN_ID"])
            (directory / "qualification.json").write_text(json.dumps(proof))
            return
        verify_candidate(candidate, record)
        if args.action == "promote":
            validate_request(version, candidate, quality_run)
            verify_qualification(
                record,
                json.loads((directory / "qualification.json").read_text()),
                quality_run,
                os.environ["GITHUB_SHA"],
            )
            promote(version, record["digests"])
            with Path(os.environ["GITHUB_OUTPUT"]).open("a") as out:
                print("source=" + record["source"], file=out)
                for component, digest in record["digests"].items():
                    print(f"{component}={digest}", file=out)


if __name__ == "__main__":
    main()
