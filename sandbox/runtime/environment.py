#!/opt/nexaflow/.venv/bin/python -I
"""Report tools in this image without revealing process settings or credentials."""

import json
import platform
import shutil
from importlib.metadata import distributions
from pathlib import Path

COMMANDS = """
bash sh python python3 node npm npx pnpm tsc tsx uv perl
nexaflow-preview nexaflow-snapshot
ls cp mv mkdir rm find tree file cat head tail wc sort uniq cut tr xargs
awk sed rg grep jq yq sqlite3 tar gzip bzip2 xz zip unzip 7z
git diff patch curl wget openssl sha256sum base64
libreoffice soffice markitdown
""".split()


def inventory():
    root = Path(__file__).resolve().parents[1]
    return {
        "profile": "base",
        "bash_helpers": {"nexaflow-process": ["start", "status", "logs", "stop", "wait"]},
        "python": platform.python_version(),
        "commands": {name: path for name in COMMANDS if (path := shutil.which(name))},
        "python_packages": {
            dist.name: dist.version for dist in distributions() if dist.name
        },
        "node_packages": json.loads((root / "node/package.json").read_text())["dependencies"],
        "node_type_roots": str(root / "node/node_modules/@types"),
    }


if __name__ == "__main__":
    print(json.dumps(inventory(), sort_keys=True))
