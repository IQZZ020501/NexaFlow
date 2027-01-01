"""Bounded checks for extractable Chinese text missing from the rendered page."""

import pymupdf

MAX_STYLES = 16
MAX_SAMPLES = 96


def check_cjk_render(page, *, pixmap=None, scale=None):
    """Share the preview raster when available, render only eligible pages on export."""
    if scale is None:
        scale = min(2, 1080 / max(page.rect.width, page.rect.height))
    matrix = pymupdf.Matrix(scale, scale)
    rotation = page.rotation_matrix
    groups = {}
    for span in page.get_texttrace():
        # Skip invisible OCR, vertical text and glyphs too small to measure.
        size = span["size"]
        if (
            span["type"] not in (0, 1) or span["opacity"] < 0.1
            or span["dir"] != (1, 0) or size * scale < 7
        ):
            continue
        # insert_text scales border_width by font size. Heavy outlines can
        # turn a title into solid blocks even if the font is embedded correctly.
        if (
            span["type"] == 1 and span["linewidth"] >= .25 * size
            and any(0x3400 <= char[0] <= 0x9fff for char in span["chars"])
        ):
            raise ValueError(
                f"Page {page.number + 1} has excessively thick CJK text strokes. "
                "Rebuild with render_mode=0 and an explicit fill color or a real bold font."
            )
        style = (span["font"], round(size, 1))
        for code, _, (x, y), bounds in span["chars"]:
            if not 0x3400 <= code <= 0x9fff:
                continue
            # Broken CID mappings can leave just a zero-width origin. Reserve
            # a separate sample for these, even for a single unit after a number.
            key = None if bounds[2] <= bounds[0] else style
            if key is not None and key not in groups and len(groups) >= MAX_STYLES:
                continue
            if len(groups.get(key, ())) >= MAX_SAMPLES:
                continue
            box = pymupdf.Rect(x + .1 * size, y - .76 * size, x + .9 * size, y) * rotation
            if page.rect.contains(box):
                groups.setdefault(key, []).append(box * matrix)
    if not groups:
        return False
    if pixmap is None:
        pixmap = page.get_pixmap(matrix=matrix, annots=False, alpha=False)
    # Share the page budget across styles so a long body cannot crowd out
    # a short heading painted later, or dilute a broken font's blank ratio.
    limit = MAX_SAMPLES // len(groups)
    for key, boxes in groups.items():
        sample = boxes[:limit]
        blank = sum(pixmap.color_topusage(clip=box)[0] >= .99 for box in sample)
        if (key is None and blank) or blank >= .85 * len(sample):
            raise ValueError(
                f"Page {page.number + 1} has extractable CJK text but glyphs render blank. "
                "Rebuild from source with pdf_kit.text_box or pymupdf.Font('cjk').buffer "
                "for all Chinese text, then call doc.subset_fonts() once before saving."
            )
    return True
