"""Paginated HTML reports and measured CJK text for fixed-position PDF work."""

import sys
from html import escape
from io import BytesIO
from pathlib import Path

import pymupdf as pdf

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from office_design.theme import palette, rgb


def _html(value):
    return escape(str(value)).replace("\n", "<br>")


def _color(value):
    return tuple(channel / 255 for channel in rgb(value))


def text_box(page, rect, text, *, size=11, color="202C2B", align=0):
    """Fixed layouts only. PyMuPDF writes nothing when the text does not fit."""
    rect = pdf.Rect(rect)
    if rect.is_empty or not page.rect.contains(rect):
        raise ValueError("Text box outside the page.")
    page.insert_font(fontname="NFcjk", fontbuffer=pdf.Font("cjk").buffer)
    spare = page.insert_textbox(
        rect,
        str(text),
        fontsize=size,
        fontname="NFcjk",
        color=_color(color),
        align=align,
        render_mode=0,
    )
    if spare < 0:
        raise ValueError(f"Text overflow: increase box height by {-spare:.1f} pt.")
    return spare


class Report:
    """Compose new A4 reports in reading order. Never round-trip existing PDFs."""

    def __init__(
        self,
        title,
        *,
        subtitle="",
        metadata=None,
        cover=True,
        theme="ocean",
        accent=None,
    ):
        self.title, self.cover = title, cover
        self.colors = c = palette(theme, accent)
        self.archive = pdf.Archive()
        self.archive.add(pdf.Font("cjk").buffer, "report.ttf")
        self.css = f"""
        @font-face {{ font-family: Report; src: url(report.ttf); }}
        body {{ margin:0; font-size:11pt; font-family:Report; line-height:1.55; color:#{c.ink}; }}
        h1,h2,h3,th {{ font-weight:normal; break-after:avoid; page-break-after:avoid; }}
        h1 {{ font-size:23pt; margin:0 0 11pt; }}
        h2 {{ font-size:17pt; margin:11pt 0 6pt; }}
        h3 {{ font-size:14pt; margin:8pt 0 5pt; }}
        p {{ margin:0 0 9pt; }}
        .cover h1 {{ font-size:34pt; line-height:1.35; }}
        .sub {{ font-size:15pt; color:#{c.muted}; margin-bottom:36pt; }}
        .note {{ padding:10pt 13pt; margin:6pt 0 12pt; background-color:#{c.soft}; }}
        table {{ border-collapse:collapse; width:100%; margin:0; }}
        td,th {{ padding:6pt; font-size:10pt; border-bottom:.55pt solid #{c.rule};
                 text-align:left; vertical-align:top; }}
        th {{ border-top:1.5pt solid #{c.accent}; border-bottom:1pt solid #{c.ink}; }}
        tr {{ page-break-inside:avoid; }}
        .stripe td,.stats td {{ background-color:#{c.soft}; }}
        .value {{ font-size:19pt; }}
        .caption {{ text-align:center; font-size:9pt; color:#{c.muted}; }}
        """
        self.blocks = []
        self._images = 0
        meta = "".join(
            f"<p>{_html(key)}　{_html(value)}</p>"
            for key, value in (metadata or {}).items()
        )
        self.intro = (
            f'<div class="{"cover" if cover else "title"}"><h1>{_html(title)}</h1>'
            f'<p class="sub">{_html(subtitle)}</p>{meta}</div>'
        )
        if not cover:
            self.html(self.intro)

    def html(self, markup):
        """Use trusted local markup only; escape imported text or use paragraph()."""
        self.blocks.append(("flow", markup))

    def heading(self, text, level=2):
        if level not in (1, 2, 3):
            raise ValueError("Use heading levels 1–3.")
        self.blocks.append(("heading", f"<h{level}>{_html(text)}</h{level}>"))

    def paragraph(self, text):
        self.html(f"<p>{_html(text)}</p>")

    def callout(self, text):
        self.blocks.append(("keep", f'<div class="note">{_html(text)}</div>'))

    def kpis(self, items):
        if not items:
            raise ValueError("Provide at least one KPI.")
        cells = "".join(
            f'<td style="width:{100 / len(items):.3f}%">{_html(label)}<br><span class="value">{_html(value)}</span></td>'
            for label, value in items.items()
        )
        self.blocks.append(("keep", f'<table class="stats"><tr>{cells}</tr></table>'))

    def table(self, headers, rows, *, striped=True):
        if not headers or not rows or any(len(row) != len(headers) for row in rows):
            raise ValueError(
                "Supply a header for each data column and at least one row."
            )
        head = "<tr>" + "".join(f"<th>{_html(h)}</th>" for h in headers) + "</tr>"
        body = []
        for i, row in enumerate(rows):
            style = ' class="stripe"' if striped and i % 2 else ""
            cells = "".join(f"<td>{_html(value)}</td>" for value in row)
            body.append(f"<tr{style}>{cells}</tr>")
        self.blocks.append(("table", (head, body)))

    def figure(self, image, caption, *, width=450):
        if not 0 < width <= 485:
            raise ValueError("Keep the chart inside the printable width.")
        self._images += 1
        name = f"figure-{self._images}.png"
        self.archive.add(Path(image).read_bytes(), name)
        markup = (
            f'<p style="text-align:center"><img src="{name}" '
            f'style="width:{width}pt"></p><p class="caption">{_html(caption)}</p>'
        )
        self.blocks.append(("keep", markup))

    def _story(self, text):
        return pdf.Story(html=text, user_css=self.css, archive=self.archive)

    def save(self, path):
        if not self.blocks:
            raise ValueError("A report needs body content.")
        pages = _Pages(self)
        if self.cover:
            pages.begin()
            pages.top = 165
            pages.draw(self.intro, keep=True)
        pages.begin()
        for i, (kind, content) in enumerate(self.blocks):
            if kind == "table":
                pages.table(*content)
            else:
                if kind == "heading" and pages.top > 66 and not pages.fits_heading(i):
                    pages.begin()
                pages.draw(content, keep=kind != "flow")
        pages.writer.end_page()
        pages.writer.close()
        with pdf.open(stream=pages.buffer.getvalue(), filetype="pdf") as doc:
            for page in doc:
                page.draw_rect(
                    page.rect, color=None, fill=_color(self.colors.paper), overlay=False
                )
            count = len(doc) - int(self.cover)
            for i in range(count):
                page = doc[i + int(self.cover)]
                w, h = page.rect.width, page.rect.height
                text_box(
                    page,
                    (54, 25, w - 54, 52),
                    self.title,
                    size=9,
                    color=self.colors.muted,
                )
                text_box(
                    page,
                    (54, h - 40, w - 54, h - 18),
                    f"第 {i + 1} / {count} 页",
                    size=9,
                    color=self.colors.muted,
                    align=2,
                )
            doc.set_metadata({"title": self.title})
            doc.subset_fonts()
            content = doc.tobytes(garbage=4, deflate=True)
        if len(content) > 5 * 1024 * 1024:
            raise ValueError(
                "Report exceeds 5 MiB. Compress figures or split the document."
            )
        Path(path).write_bytes(content)


class _Pages:
    def __init__(self, report):
        self.report = report
        self.buffer = BytesIO()
        self.writer = pdf.DocumentWriter(self.buffer)
        self.paper = pdf.paper_rect("a4")
        self.count = 0

    def begin(self):
        if self.count >= 100:
            raise ValueError("Split the report before 100 pages.")
        if self.count:
            self.writer.end_page()
        self.device = self.writer.begin_page(self.paper)
        self.top = 66
        self.count += 1

    @property
    def remaining(self):
        return pdf.Rect(54, self.top, self.paper.width - 54, self.paper.height - 58)

    def fits_heading(self, index):
        """Reserve following headings, the first row, a figure or two lines."""
        rect = self.remaining
        for kind, content in self.report.blocks[index:]:
            if kind == "flow":
                return rect.height >= 42
            if kind == "table":
                head, rows = content
                content = "<table>" + head + rows[0] + "</table>"
            if rect.height < 24:
                return False
            more, filled = self.report._story(content).place(rect)
            if more or filled[3] > rect.y1:
                return False
            if kind != "heading":
                return True
            rect.y0 = filled[3] + 3
        return True

    def draw(self, markup, *, keep):
        if self.remaining.height < 24:
            self.begin()
        story = self.report._story(markup)
        while True:
            more, filled = story.place(self.remaining)
            if filled[3] > self.remaining.y1 + 0.1 or (
                more and (keep or filled[3] <= self.top)
            ):
                if self.top == 66 or (self.report.cover and self.count == 1):
                    raise ValueError(
                        "Block does not fit a page. Split it or resize its contents."
                    )
                self.begin()
                continue
            story.draw(self.device)
            if not more:
                self.top = filled[3] + 3
                return
            self.begin()

    def table(self, head, rows):
        # MuPDF does not reliably repeat THEAD or keep rows together. Measure
        # complete row groups and repeat the header for each rendered fragment.
        first = 0
        while first < len(rows):
            low, high = first + 1, min(first + 60, len(rows))
            best = None
            while low <= high and self.remaining.height > 30:
                end = (low + high) // 2
                story = self.report._story(
                    "<table>" + head + "".join(rows[first:end]) + "</table>"
                )
                more, filled = story.place(self.remaining)
                if more or filled[3] > self.remaining.y1 + 0.1:
                    high = end - 1
                else:
                    best = story, filled[3], end
                    low = end + 1
            if best:
                story, self.top, first = best
                story.draw(self.device)
                self.top += 10
            elif self.top == 66:
                raise ValueError("Table row too tall. Split the row before rendering.")
            if first < len(rows):
                self.begin()
