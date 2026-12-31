"""Generate pptx page previews without changing the source."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from office_design.preview import preview_cli, preview_office


def preview_deck(source: Path, output_dir: Path) -> dict:
    if source.suffix.lower() != ".pptx":
        raise ValueError("Presentation input must be a .pptx file.")
    return preview_office(source, output_dir)


if __name__ == "__main__":
    preview_cli(".pptx")
