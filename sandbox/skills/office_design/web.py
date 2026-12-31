"""Offline responsive starting styles and static checks for standalone chat pages."""

import argparse
import json
import re
import subprocess
import sys
from html import escape
from html.parser import HTMLParser
from pathlib import Path

if __package__:
    from .theme import palette
else:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from office_design.theme import palette


def page(title, body, *, css="", script="", lang="zh-CN", theme="ocean", accent=None):
    """Wrap authored markup. Escape all untrusted text before interpolating it."""
    c = palette(theme, accent)
    return f"""<!doctype html>
<html lang="{escape(lang)}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{escape(title)}</title>
<style>
:root{{--paper:#{c.paper};--ink:#{c.ink};--muted:#{c.muted};--accent:#{c.accent};
--soft:#{c.soft};--rule:#{c.rule};--on-accent:#{c.on_accent};--gap:clamp(16px,3vw,44px)}}
*{{box-sizing:border-box;min-width:0}}
body{{margin:0;color:var(--ink);background:var(--paper);overflow-wrap:anywhere;
font:1rem/1.65 "Liberation Sans","PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif}}
main{{width:min(1120px,100% - 2*var(--gap));margin:auto;padding-block:var(--gap)}}
h1,h2,h3,p,figure{{margin:0}}
h1,h2,h3{{line-height:1.18;text-wrap:balance}}
h1{{font-size:clamp(2rem,5.25vw,4.6rem);letter-spacing:-.03em}}
h2{{font-size:clamp(1.35rem,3vw,2rem)}}
p{{max-width:65ch}}
img,svg,video,canvas{{max-width:100%;height:auto}}
a{{color:var(--accent);text-underline-offset:.2em}}
button,input,select,textarea{{font:inherit;max-width:100%}}
button{{cursor:pointer;min-height:44px}}
:focus-visible{{outline:3px solid currentColor;outline-offset:4px}}
table{{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}}
th,td{{text-align:start;border-bottom:1px solid var(--rule);padding:.65rem .5rem}}
.scroll,pre{{overflow:auto;max-width:100%}}
.split{{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--gap)}}
@media(max-width:680px){{.split{{grid-template-columns:1fr}}}}
@media(prefers-reduced-motion:reduce){{*,*::before,*::after{{animation:none!important;
transition:none!important;scroll-behavior:auto!important}}}}
{css}
</style></head><body>{body}<script>{script}</script></body></html>"""


class _Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.viewport = False
        self.ids = set()
        self.warnings = set()
        self.scripts = []
        self.inline = None

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "meta" and (a.get("name") or "").lower() == "viewport":
            self.viewport = "width=device-width" in (a.get("content") or "").replace(
                " ", ""
            )
        if "id" in a:
            if a["id"] in self.ids:
                self.warnings.add("Duplicate element ID.")
            self.ids.add(a["id"])
        if tag == "img" and "alt" not in a:
            self.warnings.add("Image missing alt attribute.")
        if (
            tag in {"img", "source"}
            and a.get("srcset")
            and not a["srcset"].startswith("data:")
        ):
            self.warnings.add(
                "Inline external or relative resources for offline preview."
            )
        if tag in {"iframe", "object", "embed"} or (tag == "form" and a.get("action")):
            self.warnings.add(
                "Embedded frame, object or form action is unavailable in chat."
            )
        if (
            tag == "script"
            and not a.get("src")
            and (a.get("type") or "").lower()
            in ("", "text/javascript", "application/javascript", "module")
        ):
            self.inline = (a.get("type") == "module", [])
        for key in ("src", "poster", "href", "xlink:href"):
            if key == "href" and tag not in ("link", "image", "use"):
                continue
            url = (a.get(key) or "").strip().lower()
            if url and not url.startswith(("data:", "#")):
                self.warnings.add(
                    "Inline external or relative resources for offline preview."
                )

    def handle_endtag(self, tag):
        if tag == "script" and self.inline is not None:
            self.scripts.append(self.inline)
            self.inline = None

    def handle_data(self, data):
        if self.inline is not None:
            self.inline[1].append(data)


def check_html(text, *, syntax=False):
    """Report likely preview issues without executing user JavaScript."""
    parsed = _Page()
    try:
        parsed.feed(text)
        parsed.close()
    except (AssertionError, ValueError):
        return ["Malformed HTML. Check the saved markup."]
    if not parsed.viewport:
        parsed.warnings.add("Missing mobile viewport.")
    if parsed.inline is not None:
        parsed.warnings.add("Unclosed script.")
    if re.search(r"""@import\s|url\(\s*['"]?(?!data:|#)[\w/.]""", text, re.IGNORECASE):
        parsed.warnings.add(
            "Inline CSS resources; remote styles and fonts are unavailable."
        )
    for index, (module, parts) in enumerate(parsed.scripts):
        script = "".join(parts)
        if re.search(
            r"\b(fetch\s*\(|XMLHttpRequest\b|localStorage\b|sessionStorage\b|WebSocket\b)",
            script,
        ):
            parsed.warnings.add("Network and storage APIs are unavailable in chat.")
        if syntax and script.strip():
            if index >= 24:
                parsed.warnings.add("Combine inline scripts before checking syntax.")
                break
            result = subprocess.run(
                ["node", "--check", "--input-type", "module" if module else "commonjs"],
                input=script,
                text=True,
                capture_output=True,
                timeout=5,
                check=False,
            )
            if result.returncode:
                parsed.warnings.add("Inline script failed node --check.")
    return sorted(parsed.warnings)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    args = parser.parse_args()
    warnings = check_html(args.source.read_text(encoding="utf-8"), syntax=True)
    print(json.dumps({"warnings": warnings, "visual_review": "not_performed"}))
    raise SystemExit(1 if warnings else 0)
