"""Generate xlsx page previews without changing the source."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from office_design.preview import preview_cli

if __name__ == "__main__":
    preview_cli(".xlsx")
