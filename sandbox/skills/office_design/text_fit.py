"""Conservative slide text estimates in points. Not a substitute for rendering."""

from itertools import islice
from unicodedata import combining, east_asian_width

from .slide_content import content_warnings


def _advance(char):
    if combining(char):
        return 0
    if east_asian_width(char) in ("W", "F"):
        return 1
    if char in " iIl.,:;!'":
        return 0.3
    return 0.84 if char in "MW@%" else 0.55


def text_width(text, size):
    return sum(map(_advance, text)) * size


def text_height(text, width, size, spacing=1.3):
    """Estimate CJK and Latin wraps, respecting paragraph and soft breaks."""
    lines = 1
    used = 0
    for char in text:
        if char in "\n\v":
            lines += 1
            used = 0
            continue
        advance = _advance(char) * size
        if used and used + advance > width:
            lines += 1
            used = 0
        used += advance
    return lines * spacing * size


def slide_warnings(slide, number):
    """Review native data and estimate layout for unrotated, ungrouped text."""
    from pptx.enum.text import MSO_AUTO_SIZE

    boxes = []
    issues = list(islice(content_warnings(slide, number), 10))
    for shape in slide.shapes:
        if not shape.has_text_frame or not shape.text.strip() or shape.rotation:
            continue
        if None in (shape.left, shape.top, shape.width, shape.height):
            continue
        frame = shape.text_frame
        x = shape.left.pt + frame.margin_left.pt
        y = shape.top.pt + frame.margin_top.pt
        w = shape.width.pt - frame.margin_left.pt - frame.margin_right.pt
        h = shape.height.pt - frame.margin_top.pt - frame.margin_bottom.pt
        label = f"Slide {number}: '{shape.name[:64]}'"
        if frame.auto_size != MSO_AUTO_SIZE.TEXT_TO_FIT_SHAPE:
            height = 0
            for para in frame.paragraphs:
                sizes = [r.font.size.pt for r in para.runs if r.font.size]
                size = max(sizes, default=para.font.size.pt if para.font.size else 16)
                spacing = para.line_spacing or 1.15
                if hasattr(spacing, "pt"):
                    spacing = spacing.pt / max(size, 1)
                if frame.word_wrap is False:
                    lines = para.text.split("\v")
                    height += len(lines) * size * spacing
                    if any(text_width(line, size) > w * 1.1 + 3 for line in lines):
                        issues.append(f"{label} possible unwrapped text overflow.")
                        break
                else:
                    height += text_height(para.text, w, size, spacing)
                height += sum(
                    gap.pt for gap in (para.space_before, para.space_after) if gap
                )
            if height > h + max(3, h * 0.08):
                issues.append(
                    f"{label} possible text overflow ({height:.0f}pt needed, {h:.0f}pt available)."
                )
        if w > 0 and h > 0:
            boxes.append((x, x + w, y, y + h, shape.name[:64]))
        if len(issues) >= 20 or len(boxes) > 500:
            return issues + [
                f"Slide {number}: text inspection truncated; review visually."
            ]
    boxes.sort()
    for i, (x, right, y, bottom, name) in enumerate(boxes):
        for left, end, top, base, other in boxes[i + 1 :]:
            if left >= right - 2:
                break
            overlap = min(bottom, base) - max(y, top)
            if overlap > 2 and min(right, end) - left > 2:
                issues.append(
                    f"Slide {number}: text boxes '{name}' and '{other}' overlap; check rendered text."
                )
                if len(issues) >= 20:
                    return issues
    return issues
