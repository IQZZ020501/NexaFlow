# NexaFlow built-in Skills

These project-authored guides are maintained for the actual NexaFlow runtime;
they are not verbatim copies of third-party proprietary Skill files.

- `documents`: read/create/revise DOCX, preserving the source and previewing pages.
- `pdf`: PyMuPDF page operations, forms, extraction and rendering.
- `pptx`: free-form python-pptx design and targeted revisions of editable decks.
- `spreadsheets`: pandas analysis and openpyxl workbook preservation.
- `skill-creator`: author and validate importable workspace Skill packages.

Each selectable Tool accepts `{}` and loads the full version-pinned SKILL.md.
The model then uses already-authorized bash in the Run-private OpenSandbox guest.
Skill loading itself does not execute code or grant new permissions. The business
image contains only these Markdown guides; helper scripts and locked Python/Office
dependencies belong to the execution image.

New reports can compose `design_kit.py`, `doc_kit.py`, `sheet_kit.py` and
`pdf_kit.py` from the respective Skill's scripts directory. The shared
`office_design/` library contains five optional palettes, chart helpers, preview
and text measurements, plus 51 Lucide icons extracted from lucide-react 1.96.0
under [its bundled licenses](office_design/LUCIDE-LICENSE). It is part of the
execution image and has no separate Tool or permissions. Use the existing
file's own styles and package when editing. Keep each file guide within 12,000
UTF-8 bytes and sync the displayed copies in `frontend/src/lib/builtin-skill-docs.ts`.

The four `scripts/preview.py` commands produce page PNGs and a numbered
`contact-sheet.png` under a scratch directory. Office previews use independent
LibreOffice profiles. PDFs render directly in PyMuPDF. Check the returned
warnings and enlarge changed pages when image review is available. For HTML
use `office_design.web.page` and run `python /opt/nexaflow/skills/office_design/web.py FILE`
to check offline references, accessibility hints and script syntax.

Skill Creator validates package structure and limits;
it does not install/publish a Skill or guarantee script safety. Conversion and
structural validation do not constitute visual review or prove full format fidelity.

The old PPT fixed layout, composition, PPTD/WASM and compatibility implementations
have been removed. The three remaining render.py files serve only existing
DOCX/PDF/XLSX frozen legacy contracts. New calls use direct Python workflows;
Workflows use authorized MCP Tools or Agent nodes for file work. Standalone Python
Tools and Python Code nodes have been removed.

See [Skills](../../docs/SKILLS.md) for permissions, package imports, migration and
delivery, and [OpenSandbox deployment](../../deploy/opensandbox/README.md) for the
execution boundary.
