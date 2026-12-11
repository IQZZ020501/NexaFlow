"""Behavioral checks inside the execution image, without business credentials."""

import base64
import json
import os
from pathlib import Path

try:
    from .job import MAX_FILE, execute
except ImportError:
    import sys

    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from job import MAX_FILE, execute


def check_execution():
    try:
        from .renderer_checks.entrypoints import check_builtin_skill_entrypoints
        from .renderer_checks.quality import check_builtin_skill_quality_guards
    except ImportError:
        from renderer_checks.entrypoints import check_builtin_skill_entrypoints
        from renderer_checks.quality import check_builtin_skill_quality_guards

    check_builtin_skill_entrypoints()
    check_builtin_skill_quality_guards()
    result = execute(
        {
            "code": "import json, sys; print(json.loads(sys.stdin.read())['value'] + 1)",
            "stdin": '{"value": 2}',
        }
    )
    assert result["ok"] and result["stdout"].strip() == "3", result
    secret = execute(
        {"code": "import os; print(os.environ.get('DATABASE_URL', 'absent'))"}
    )
    assert secret["stdout"].strip() == "absent", secret
    for request in (
        {"code": "while True: pass", "limits": {"timeout_ms": 200}},
        {"code": "print('x' * 200000)"},
    ):
        try:
            execute(request)
        except (TimeoutError, ValueError):
            pass
        else:
            raise AssertionError("A bounded program exceeded its limit")
    for skill, fmt, inputs in (
        ("documents", "docx", {"content": "# Functional check\n\nHello OpenSandbox"}),
        ("pdf", "pdf", {"content": "# Functional check\n\nHello OpenSandbox"}),
        (
            "spreadsheets",
            "xlsx",
            {
                "workbook": {
                    "sheets": [{"name": "Data", "rows": [["Name", "Value"], ["A", 3]]}]
                }
            },
        ),

    ):
        result = execute(
            {
                "skill": skill,
                "stdin": json.dumps(inputs),
                "artifact": {"filename": "check." + fmt, "format": fmt},
                "limits": {"timeout_ms": 10000},
            }
        )
        assert result["ok"], result
        assert result["artifact"]["inspection"]["status"] == "passed", result
        content = base64.b64decode(result["artifact"]["content_base64"])
        assert 0 < len(content) <= MAX_FILE
        assert content.startswith(b"%PDF" if fmt == "pdf" else b"PK")
    try:
        from .renderer_checks.authoring import check_office_authoring
        from .renderer_checks.presentations import check_pptx_authoring
    except ImportError:
        from renderer_checks.authoring import check_office_authoring
        from renderer_checks.presentations import check_pptx_authoring
    check_pptx_authoring()
    check_office_authoring()
    for code in (
        "import os; os.symlink('/etc/passwd', output_path)",
        "import os; os.mkfifo(output_path)",
        "open(output_path, 'wb').write(b'x' * (5 * 1024 * 1024 + 1))",
    ):
        try:
            result = execute(
                {
                    "code": "import os; output_path = os.environ['NEXAFLOW_OUTPUT_PATH']; "
                    + code,
                    "artifact": {"filename": "invalid.txt", "format": "txt"},
                }
            )
        except (OSError, ValueError):
            pass
        else:
            assert not result["ok"], "Unsafe artifact accepted"


def main():
    assert os.geteuid() == 65532, (
        "Run the image checks as the unprivileged execution UID"
    )
    check_execution()
    print("EXECUTION_IMAGE_OK")


if __name__ == "__main__":
    main()
