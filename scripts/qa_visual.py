"""Render the existing Chinese design probe in the locked image and compare contact sheets."""

from __future__ import annotations

import argparse
import base64
import json
from io import BytesIO
from pathlib import Path

from scripts.qa_containers import docker
from scripts.release import ROOT

KINDS = ("pptx", "docx", "xlsx", "pdf")
BASELINE = ROOT / "sandbox/tests/visual"
RENDER = """
import base64, json, runpy, tempfile
from pathlib import Path
with tempfile.TemporaryDirectory() as directory:
    root = Path(directory)
    runpy.run_path('/opt/nexaflow/runtime/renderer_checks/design.py')['check_design'](root)
    print(json.dumps({file.parent.name: base64.b64encode(file.read_bytes()).decode()
                      for file in root.glob('*/contact-sheet.png')}))
"""


def render(image):
    if not image or image.startswith("-"):
        raise ValueError("Invalid sandbox image")
    data = docker(
        "run",
        "--rm",
        "--pull=never",
        "--network",
        "none",
        "--read-only",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges:true",
        "--user",
        "65532:65532",
        "--pids-limit",
        "96",
        "--memory",
        "512m",
        "--tmpfs",
        "/tmp:rw,nosuid,nodev,size=128m,mode=1777",
        "-e",
        "HOME=/tmp",
        "-e",
        "OPENBLAS_NUM_THREADS=1",
        "--entrypoint",
        "/opt/nexaflow/.venv/bin/python",
        image,
        "-I",
        "-c",
        RENDER,
    )
    payload = json.loads(data)
    if set(payload) != set(KINDS):
        raise ValueError("Rendering did not produce all four document previews")
    return {name: base64.b64decode(value, validate=True) for name, value in payload.items()}


def compare(reference, actual):
    from PIL import ImageChops

    if reference.size != actual.size:
        return {"passed": False, "size_changed": True}, None
    diff = ImageChops.difference(reference, actual)
    red, green, blue = diff.split()
    mask = ImageChops.lighter(red, ImageChops.lighter(green, blue)).point(
        lambda v: 255 if v > 32 else 0
    )
    changed = mask.histogram()[255] / (mask.width * mask.height)
    # A missing label may be tiny relative to an entire multi-page contact sheet.
    peak = max(
        mask.crop((x, y, x + 64, y + 64)).histogram()[255] / (64 * 64)
        for x in range(0, mask.width, 64)
        for y in range(0, mask.height, 64)
    )
    return {
        "passed": changed <= 0.003 and peak <= 0.12,
        "changed_fraction": round(changed, 6),
        "peak_tile": round(peak, 6),
    }, mask


def main():
    from PIL import Image

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", required=True)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument(
        "--record",
        action="store_true",
        help="Save a proposed baseline in a NEW directory for review",
    )
    args = parser.parse_args()
    output = args.output.resolve()
    if output.is_relative_to(BASELINE.resolve()):
        parser.error("Use a separate output directory. Review before replacing baselines.")
    output.mkdir(parents=True, exist_ok=False)
    results = {}
    for kind, content in render(args.image).items():
        with Image.open(BytesIO(content)) as page:
            current = page.convert("RGB")
        current.thumbnail((900, 900), Image.Resampling.LANCZOS)
        current.save(output / f"{kind}.png")
        if args.record:
            continue
        with Image.open(BASELINE / f"{kind}.png") as original:
            results[kind], mask = compare(original.convert("RGB"), current)
            if not results[kind]["passed"]:
                original.save(output / f"{kind}-expected.png")
                if mask is not None:
                    mask.save(output / f"{kind}-diff.png")
    if not args.record:
        (output / "visual.json").write_text(json.dumps(results))
        print(json.dumps(results))
        if not all(item["passed"] for item in results.values()):
            raise SystemExit(
                "Visual regression detected. Review the rendered pages and differences."
            )


if __name__ == "__main__":
    main()
