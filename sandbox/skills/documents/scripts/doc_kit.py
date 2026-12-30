"""New Word reports with native headings, fields and predictable table geometry."""

import re
import sys
from pathlib import Path

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from office_design.theme import CJK, LATIN, palette


def _element(parent, tag, **attrs):
    node = parent.find(qn("w:" + tag))
    if node is None:
        node = OxmlElement("w:" + tag)
        parent.append(node)
    for name, value in attrs.items():
        node.set(qn("w:" + name), str(value))
    return node


def _type(target, size, color, bold=False):
    target.font.name = LATIN
    target.font.size = Pt(size)
    target.font.color.rgb = RGBColor.from_string(color)
    target.font.bold = bold
    fonts = _element(target._element.get_or_add_rPr(), "rFonts", eastAsia=CJK)
    for name in ("asciiTheme", "hAnsiTheme", "eastAsiaTheme", "cstheme"):
        fonts.attrib.pop(qn("w:" + name), None)


def _field(paragraph, name):
    node = OxmlElement("w:fldSimple")
    node.set(qn("w:instr"), name)
    node.set(qn("w:dirty"), "true")
    paragraph._p.append(node)


class Report:
    """Start a new A4 report. For revisions keep the source Document instead."""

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
        self.doc = Document()
        self.doc.core_properties.title = title
        c = self.colors = palette(theme, accent)
        section = self.doc.sections[0]
        section.page_width, section.page_height = Cm(21), Cm(29.7)
        section.left_margin = section.right_margin = Cm(2.4)
        section.top_margin = section.bottom_margin = Cm(2.5)
        self.width = section.page_width - section.left_margin - section.right_margin
        # Word paper is white in print, including for a dark presentation theme.
        self.ink = c.ink if theme != "night" else c.paper
        self.muted = c.muted if theme != "night" else "465967"
        self.tint = c.soft if theme != "night" else "EFF7F8"
        normal = self.doc.styles["Normal"]
        _type(normal, 10.5, self.ink)
        normal.paragraph_format.line_spacing = 1.4
        normal.paragraph_format.space_after = Pt(6)
        normal.paragraph_format.widow_control = True
        for level, size in enumerate((19, 15, 12), 1):
            style = self.doc.styles[f"Heading {level}"]
            _type(style, size, self.ink if level != 3 else self.muted, True)
            style.paragraph_format.keep_with_next = True
            style.paragraph_format.keep_together = True
            style.paragraph_format.space_before = Pt(20 if level == 1 else 12)
            style.paragraph_format.space_after = Pt(6)
        heading = self.doc.add_paragraph()
        heading.paragraph_format.keep_with_next = True
        heading.paragraph_format.space_after = Pt(12)
        if cover:
            heading.paragraph_format.space_before = Cm(4)
        _type(heading.add_run(title), 32 if cover else 23, self.ink, True)
        if subtitle:
            _type(self.doc.add_paragraph().add_run(subtitle), 14, self.muted)
        if metadata:
            self._rows(list(metadata.items()), (1, 3), header=False)
        if cover:
            section = self.doc.add_section(WD_SECTION.NEW_PAGE)
            # A pagination hint for readers that merge equal-size sections.
            # This does not insert a second manual page break in Writer.
            _element(self.doc.paragraphs[-1].add_run()._r, "lastRenderedPageBreak")
            section.header.is_linked_to_previous = False
            section.footer.is_linked_to_previous = False
        number = OxmlElement("w:pgNumType")
        number.set(qn("w:start"), "1")
        section._sectPr.insert_element_before(number, "w:cols", "w:docGrid")
        header = section.header.paragraphs[0]
        _type(header.add_run(title), 9, self.muted)
        footer = section.footer.paragraphs[0]
        footer.alignment = WD_ALIGN_PARAGRAPH.RIGHT
        _type(self.doc.styles["Footer"], 9, self.muted)
        _field(footer, "PAGE")
        self.cover = cover
        self._end = None
        if not cover:
            footer.add_run(" / ")
            _field(footer, "NUMPAGES")

    def save(self, path):
        if self.cover:
            # Writer omits SECTIONPAGES and counts the cover (and sometimes a
            # virtual blank) in NUMPAGES. Reference the actual last body page.
            if self._end is None:
                footer = self.doc.sections[1].footer.paragraphs[0]
                footer.add_run(" / ")
                _field(footer, "PAGEREF NFReportEnd")
                start = OxmlElement("w:bookmarkStart")
                start.set(qn("w:name"), "NFReportEnd")
                end = OxmlElement("w:bookmarkEnd")
                identifiers = self.doc._element.xpath("//w:bookmarkStart/@w:id")
                identifier = str(max(map(int, identifiers), default=-1) + 1)
                for tag in (start, end):
                    tag.set(qn("w:id"), identifier)
                self._end = start, end
            # This also handles a report ending with a table. Appending moves
            # the two nodes if the author added content after a first draft.
            last = self.doc._element.body.xpath(".//w:p")[-1]
            last.extend(self._end)
        self.doc.save(path)

    def _rows(self, rows, weights, *, header, striped=False, padding=None):
        if (
            not rows
            or not weights
            or min(weights) <= 0
            or any(len(row) != len(weights) for row in rows)
        ):
            raise ValueError("Provide positive column weights and a rectangular table.")
        widths = [round(self.width * v / sum(weights)) for v in weights]
        vertical, horizontal = padding or ((112, 112) if header else (132, 132))
        numeric = {
            j
            for j in range(len(widths))
            if header
            and len(rows) > 1
            and all(
                re.fullmatch(r"[+-]?[\d,]+(?:\.\d+)?%?", str(row[j]))
                for row in rows[1:]
            )
        }
        t = self.doc.add_table(rows=0, cols=len(widths))
        t.autofit = False
        for col, width in zip(t.columns, widths):
            col.width = width
        borders = _element(t._tbl.tblPr, "tblBorders")
        for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
            _element(
                borders,
                edge,
                val="single" if header and edge == "bottom" else "nil",
                sz=6,
                color=self.colors.rule,
            )
        for i, values in enumerate(rows):
            row = t.add_row()
            props = row._tr.get_or_add_trPr()
            _element(props, "cantSplit")
            if header and i == 0:
                _element(props, "tblHeader")
            for j, (cell, value) in enumerate(zip(row.cells, values)):
                cell.width = widths[j]
                cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
                tc = cell._tc.get_or_add_tcPr()
                margin = _element(tc, "tcMar")
                for edge, inset in (
                    ("top", vertical),
                    ("bottom", vertical),
                    ("left", horizontal),
                    ("right", horizontal),
                ):
                    _element(margin, edge, w=inset, type="dxa")
                p = cell.paragraphs[0]
                p.paragraph_format.space_after = Pt(0)
                if (
                    j in numeric
                    or isinstance(value, (int, float))
                    and not isinstance(value, bool)
                ):
                    p.alignment = WD_ALIGN_PARAGRAPH.RIGHT
                is_header = header and not i
                if is_header or (striped and i % 2):
                    _element(tc, "shd", fill=self.ink if is_header else self.tint)
                if is_header:
                    p.paragraph_format.keep_with_next = True
                _type(
                    p.add_run(str(value)),
                    10,
                    "FFFFFF" if is_header else self.ink,
                    bool(is_header or (not header and j == 0 and len(widths) > 1)),
                )
        return t

    def table(self, rows, weights, *, striped=True):
        return self._rows(rows, weights, header=True, striped=striped)

    def callout(self, text):
        t = self._rows([[text]], [1], header=False, padding=(200, 260))
        props = t.cell(0, 0)._tc.get_or_add_tcPr()
        _element(props, "shd", fill=self.tint)
        return t

    def figure(self, image, caption):
        paragraph = self.doc.add_paragraph()
        paragraph.paragraph_format.keep_with_next = True
        paragraph.add_run().add_picture(
            str(image) if isinstance(image, Path) else image, width=self.width
        )
        label = self.doc.add_paragraph(style="Caption")
        label.alignment = WD_ALIGN_PARAGRAPH.CENTER
        _type(label.add_run(caption), 9, self.muted)
