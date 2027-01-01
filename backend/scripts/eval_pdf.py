"""Check the rendered PDF regions corresponding to required page fields."""

from contextlib import closing

import pypdfium2 as pdfium

MAX_FIELD_CHARS = 4096


def _painted(image, position, box):
    x0, y0, x1, y1 = box
    # An empty outline can still have a full advance width and a Unicode value.
    left, top = position.to_bitmap(x0, y1)
    right, bottom = position.to_bitmap(x1, y0)
    left, right = sorted((left, right))
    top, bottom = sorted((top, bottom))
    left, top = max(0, left), max(0, top)
    right, bottom = min(right, image.width), min(bottom, image.height)
    if left >= right or top >= bottom:
        return False
    # Include the edge of solid strokes (e.g. I) without introducing off-page ink.
    region = image.crop(
        (max(0, left - 1), max(0, top - 1), min(image.width, right + 1), min(image.height, bottom + 1))
    )
    return any(high - low > 8 for low, high in region.getextrema())


def _occurrences(text, label, remaining):
    indices = []
    count = 0
    with closing(text.search(label, match_case=True)) as search:
        while hit := search.get_next():
            start, length = hit
            if not 0 < length <= remaining - len(indices):
                raise ValueError("PDF field inspection limit exceeded.")
            indices.extend(range(start, start + length))
            count += 1
    return count, indices


def visible_fields(content, rules, extracted):
    """Render each requested page once. A visible footer cannot excuse a blank field."""
    wanted = {}
    for number, label in rules:
        if number <= len(extracted) and label in extracted[number - 1]:
            wanted.setdefault(number, set()).add(label)

    visible = set()
    remaining = MAX_FIELD_CHARS
    with pdfium.PdfDocument(content) as document:
        for number, labels in wanted.items():
            with closing(document[number - 1]) as page, closing(page.get_textpage()) as text:
                scale = min(3, 1600 / max(page.get_size()))
                with closing(page.render(scale=scale)) as bitmap:
                    image = bitmap.to_pil().convert("RGB")
                    position = bitmap.get_posconv(page)
                    for label in labels:
                        count, indices = _occurrences(text, label, remaining)
                        remaining -= len(indices)
                        if count < extracted[number - 1].count(label):
                            continue
                        if all(
                            _painted(image, position, text.get_charbox(i))
                            for i in indices
                            if not chr(pdfium.raw.FPDFText_GetUnicode(text, i)).isspace()
                        ):
                            visible.add((number, label))
    return frozenset(visible)
