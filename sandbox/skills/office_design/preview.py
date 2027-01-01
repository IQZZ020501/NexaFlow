"""One bounded Office/PDF preview path for the four file guides."""

import argparse
import json
import math
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

import pymupdf
from PIL import Image, ImageDraw

from .pdf_visibility import check_cjk_render

FILTERS = {".pptx": "impress", ".docx": "writer", ".xlsx": "calc"}


def preview_pdf(source: Path, output_dir: Path, *, prefix="page", expect_cjk=False):
    """Render without modifying the input. All images fit the view_image limits."""
    output_dir.mkdir(parents=True, exist_ok=True)
    images, sizes, warnings = [], [], []
    cjk_pages = []
    with pymupdf.open(source) as document:
        count = len(document)
        if not document.is_pdf or document.needs_pass or not 1 <= count <= 100:
            raise ValueError("Provide 1 to 100 unlocked PDF pages.")
        first = document[0].rect
        if first.is_empty or first.is_infinite:
            raise ValueError("Invalid page size.")
        columns = min(
            count, max(1, math.ceil(math.sqrt(count * first.height / first.width)))
        )
        columns = max(math.ceil(count / 16), min(columns, 16))
        rows = math.ceil(count / columns)
        scale = min(
            (1560 // columns - 16) / first.width,
            (1560 // rows - 28) / first.height,
            1.15,
        )
        width, height = (
            max(60, int(first.width * scale) + 16),
            max(50, int(first.height * scale) + 28),
        )
        width, height = min(width, 1560 // columns), min(height, 1560 // rows)
        sheet = Image.new("RGB", (columns * width, rows * height), "#e8ecf1")
        draw = ImageDraw.Draw(sheet)
        for i, page in enumerate(document):
            rect = page.rect
            sizes.append([round(rect.width, 1), round(rect.height, 1)])
            if rect.is_empty or rect.is_infinite:
                raise ValueError("Invalid page size.")
            scale = 1598 / max(rect.width, rect.height)
            pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False)
            path = output_dir / f"{prefix}-{i + 1:03}.png"
            image = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
            image.save(path, compress_level=2)
            if path.stat().st_size > 5 * 1024 * 1024:
                image.thumbnail((1200, 1200))
                image.save(path)
            images.append(str(path))
            text = page.get_text()
            if re.search(r"[\u3400-\u9fff]", text):
                cjk_pages.append(i + 1)
                try:
                    check_cjk_render(page, pixmap=pix, scale=scale)
                except ValueError as exc:
                    warnings.append(str(exc))
            if "\ufffd" in text or re.search(r"#{3,}", text):
                warnings.append(
                    f"Page {i + 1}: replacement character or ###, check fonts and widths."
                )
            image.thumbnail((width - 16, height - 28))
            if all(low == high for low, high in image.getextrema()):
                warnings.append(f"Page {i + 1}: possible blank page.")
            elif (
                prefix == "page"
                and i
                and len(text.strip()) < 35
                and not page.get_images()
            ):
                warnings.append(f"Page {i + 1}: sparse text, check page breaks.")
            x, y = (i % columns) * width, (i // columns) * height
            sheet.paste(image, (x + (width - image.width) // 2, y + 20))
            draw.text((x + 8, y + 3), str(i + 1), fill="#1e3348")
        if expect_cjk and not cjk_pages:
            warnings.append("No extractable Chinese text found.")
        contact = output_dir / "contact-sheet.png"
        sheet.save(contact)
        if contact.stat().st_size > 5 * 1024 * 1024:
            sheet.thumbnail((1200, 1200))
            sheet.save(contact)
    return {
        "pdf": str(source),
        "images": images,
        "page_count": count,
        "contact_sheet": str(contact),
        "sizes_pt": sizes,
        "cjk_pages": cjk_pages,
        "warnings": warnings,
        "visual_review": "not_performed",
    }


def convert_office(source: Path, root: Path, *, recalculate=False):
    """Convert to a separate directory with a fresh LibreOffice profile."""
    source = source.resolve(strict=True)
    suffix = source.suffix.lower()
    if suffix not in FILTERS:
        raise ValueError("Preview input must be a .pptx, .docx or .xlsx file.")
    office = shutil.which("soffice") or shutil.which("libreoffice")
    if not office:
        raise RuntimeError(
            "LibreOffice is unavailable; visual previews were not generated."
        )
    target = root / (source.stem + (".xlsx" if recalculate else ".pdf"))
    if target.exists():
        raise ValueError("Use an empty conversion directory.")
    result = subprocess.run(
        [
            office,
            "-env:UserInstallation=" + (root / "profile").as_uri(),
            "--headless",
            "--norestore",
            "--nodefault",
            "--convert-to",
            "xlsx" if recalculate else f"pdf:{FILTERS[suffix]}_pdf_Export",
            "--outdir",
            str(root),
            str(source),
        ],
        capture_output=True,
        text=True,
        timeout=90,
        check=False,
    )
    if result.returncode or not target.is_file():
        raise RuntimeError(
            "Office preview conversion failed: "
            + (result.stderr or result.stdout)[-1500:]
        )
    return target


def preview_office(source: Path, output_dir: Path, *, expect_cjk=False):
    suffix = source.suffix.lower()
    with tempfile.TemporaryDirectory(prefix="nexaflow-office-") as temporary:
        pdf = convert_office(source, Path(temporary))
        report = preview_pdf(
            pdf,
            output_dir,
            prefix="slide" if suffix == ".pptx" else "page",
            expect_cjk=expect_cjk,
        )
        target = output_dir / "preview.pdf"
        shutil.copyfile(pdf, target)
        report["pdf"] = str(target)
        return report


def preview_cli(extension):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("--output-dir", required=True, type=Path)
    parser.add_argument("--expect-cjk", action="store_true")
    args = parser.parse_args()
    if args.source.suffix.lower() != extension:
        parser.error(f"Provide a {extension} file.")
    render = preview_pdf if extension == ".pdf" else preview_office
    print(
        json.dumps(
            render(args.source, args.output_dir, expect_cjk=args.expect_cjk),
            ensure_ascii=False,
        )
    )
