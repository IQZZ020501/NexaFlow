"""Offline palette, typography and line art for the bundled authoring helpers."""

import json
import re
from dataclasses import dataclass
from functools import lru_cache
from io import BytesIO
from pathlib import Path

LATIN = "Liberation Sans"
CJK = "Noto Sans CJK SC"

# Light/dark paper, ink, accent and additional data series. Hex without '#'
# works with both Office XML and CSS (prepend '#' in CSS).
PALETTES = {
    "ocean": ("FBFAF5", "122B42", "075E83", "008979", "C36432", "7561A2"),
    "jade": ("F9FAF8", "202C2B", "00745A", "3A658F", "BC6A27", "93558B"),
    "clay": ("FBF6F0", "3D302D", "A44229", "427578", "A57B35", "715F8E"),
    "mono": ("FFFFFF", "141619", "1652DA", "455468", "128678", "BA592A"),
    "night": ("0B1727", "F0F6FF", "60E2CE", "7BAEFF", "FFC372", "C0A2FF"),
}


def rgb(value):
    return tuple(bytes.fromhex(value))


def _mix(a, b, weight):
    return (
        bytes(round(x * weight + y * (1 - weight)) for x, y in zip(rgb(a), rgb(b)))
        .hex()
        .upper()
    )


def _lightness(color):
    def linear(channel):
        c = channel / 255
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

    r, g, b = map(linear, rgb(color))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


@dataclass(frozen=True)
class Palette:
    paper: str
    ink: str
    accent: str
    muted: str
    soft: str
    rule: str
    on_accent: str
    series: tuple[str, ...]


def palette(name="ocean", accent=None):
    paper, ink, primary, *others = PALETTES[name]
    if accent is not None:
        primary = accent.removeprefix("#").upper()
        if not re.fullmatch("[0-9A-F]{6}", primary):
            raise ValueError("Use a six-digit RGB accent.")
    return Palette(
        paper,
        ink,
        primary,
        _mix(ink, paper, 0.75),
        _mix(primary, paper, 0.09),
        _mix(ink, paper, 0.22),
        "000000" if _lightness(primary) > 0.179 else "FFFFFF",
        (primary, *others),
    )


@lru_cache(maxsize=1)
def _icons():
    return json.loads(
        Path(__file__).with_name("icons.json").read_text(encoding="utf-8")
    )


def icon_names():
    return tuple(_icons())


def icon_svg(name, color="currentColor"):
    """Subset of Lucide, distributed under the adjacent LUCIDE-LICENSE."""
    if color != "currentColor" and not re.fullmatch("#[0-9a-fA-F]{6}", color):
        raise ValueError("Use currentColor or #RRGGBB.")
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" '
        f'viewBox="0 0 24 24" fill="none" stroke="{color}" stroke-width="1.75" '
        f'stroke-linecap="round" stroke-linejoin="round">{_icons()[name]}</svg>'
    )


def icon_png(name, color="075E83"):
    import pymupdf

    with pymupdf.open(
        stream=icon_svg(name, "#" + color).encode(), filetype="svg"
    ) as svg:
        return BytesIO(
            svg[0].get_pixmap(matrix=pymupdf.Matrix(6, 6), alpha=True).tobytes("png")
        )
