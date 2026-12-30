"""Editable PowerPoint primitives. Geometry is in inches, typography in points."""

import sys
from pathlib import Path

from pptx.chart.data import ChartData
from pptx.dml.color import RGBColor
from pptx.enum.chart import XL_CHART_TYPE, XL_LABEL_POSITION
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import MSO_ANCHOR, MSO_AUTO_SIZE, PP_ALIGN
from pptx.oxml.xmlchemy import OxmlElement
from pptx.util import Inches, Pt

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from office_design.charts import plot
from office_design.text_fit import text_height, text_width
from office_design.theme import CJK, LATIN, icon_names, icon_png, palette

__all__ = ["Design", "icon_names", "palette", "plot", "text_height", "text_width"]

_color = RGBColor.from_string


def _box(x, y, w, h):
    return tuple(Inches(v) for v in (x, y, w, h))


def _type(font, size, color, bold=False):
    font.name = LATIN
    font.size = Pt(size)
    font.bold = bold
    font.color.rgb = _color(color)
    props = font._element
    ea = props.find("{*}ea")
    if ea is None:
        ea = OxmlElement("a:ea")
        props.append(ea)
    ea.set("typeface", CJK)


def _fill(fill, color):
    fill.solid()
    fill.fore_color.rgb = _color(color)


class Design:
    def __init__(self, theme="ocean", accent=None):
        self.colors = palette(theme, accent)

    def background(self, slide):
        _fill(slide.background.fill, self.colors.paper)

    def text(
        self,
        slide,
        value,
        x,
        y,
        w,
        h,
        *,
        size=22,
        color=None,
        bold=False,
        padding=0,
        spacing=1.3,
        align=PP_ALIGN.LEFT,
        name=None,
    ):
        shape = slide.shapes.add_textbox(*_box(x, y, w, h))
        if name:
            shape.name = name
        frame = shape.text_frame
        frame.auto_size = MSO_AUTO_SIZE.NONE
        frame.word_wrap = True
        frame.vertical_anchor = MSO_ANCHOR.MIDDLE
        frame.margin_left = frame.margin_right = Pt(padding)
        frame.margin_top = frame.margin_bottom = Pt(padding)
        frame.text = str(value)
        for paragraph in frame.paragraphs:
            paragraph.alignment = align
            paragraph.line_spacing = spacing
            paragraph.space_after = paragraph.space_before = Pt(0)
            for run in paragraph.runs:
                _type(run.font, size, color or self.colors.ink, bold)
        return shape

    def panel(self, slide, x, y, w, h, *, color=None, rounded=True, stripe=None):
        """One flat fill. Older saved scripts may still pass a stripe position."""
        if stripe not in (None, "top", "left"):
            raise ValueError("Unknown legacy stripe position.")
        kind = MSO_SHAPE.ROUNDED_RECTANGLE if rounded else MSO_SHAPE.RECTANGLE
        box = slide.shapes.add_shape(kind, *_box(x, y, w, h))
        _fill(box.fill, color or self.colors.soft)
        box.line.fill.background()
        # Some viewers still draw the theme's outline or shadow over a:noFill.
        for style in box._element.xpath("./p:style"):
            box._element.remove(style)
        if rounded:
            box.adjustments[0] = 0.06
        return box

    def kpi(self, slide, label, value, x, y, w=3.6):
        self.panel(slide, x, y, w, 1.72)
        self.text(
            slide,
            label,
            x + 0.2,
            y + 0.10,
            w - 0.4,
            0.44,
            size=16,
            color=self.colors.muted,
        )
        self.text(slide, value, x + 0.2, y + 0.55, w - 0.4, 1, size=40, bold=True)

    def badge(self, slide, label, x, y, w):
        self.panel(slide, x, y, w, 0.4, color=self.colors.accent)
        return self.text(
            slide,
            label,
            x,
            y,
            w,
            0.4,
            size=13,
            bold=True,
            align=PP_ALIGN.CENTER,
            color=self.colors.on_accent,
        )

    def icon(self, slide, name, x, y, size=0.4):
        return slide.shapes.add_picture(
            icon_png(name, self.colors.accent), *_box(x, y, size, size)
        )

    def timeline(self, slide, labels, x, y, length, *, vertical=False, label_width=3):
        if not labels:
            raise ValueError("Timeline needs at least one label.")
        step = length / len(labels)
        if len(labels) > 1:
            line = length - step
            self.panel(
                slide,
                x + 0.08,
                y + 0.08,
                0.02 if vertical else line,
                line if vertical else 0.02,
                rounded=False,
                color=self.colors.rule,
            )
        for i, label in enumerate(labels):
            left, top = (
                x + (0 if vertical else i * step),
                y + (i * step if vertical else 0),
            )
            dot = slide.shapes.add_shape(MSO_SHAPE.OVAL, *_box(left, top, 0.18, 0.18))
            _fill(dot.fill, self.colors.accent)
            dot.line.fill.background()
            dot.shadow.inherit = False
            self.text(
                slide,
                label,
                left + (0.32 if vertical else 0),
                top + (-0.17 if vertical else 0.24),
                label_width if vertical else step - 0.1,
                0.53,
                size=18,
                bold=True,
            )

    def table(
        self, slide, rows, x, y, widths, *, row_height=0.58, striped=True, size=16
    ):
        if not rows or any(len(row) != len(widths) for row in rows):
            raise ValueError("Include headers and one width per column.")
        shape = slide.shapes.add_table(
            len(rows), len(widths), *_box(x, y, sum(widths), row_height * len(rows))
        )
        table = shape.table
        table.horz_banding = False
        for column, width in zip(table.columns, widths):
            column.width = Inches(width)
        for i, row in enumerate(rows):
            for j, value in enumerate(row):
                cell = table.cell(i, j)
                cell.text = str(value)
                cell.vertical_anchor = MSO_ANCHOR.MIDDLE
                _fill(
                    cell.fill,
                    self.colors.soft if striped and i % 2 else self.colors.paper,
                )
                for p in cell.text_frame.paragraphs:
                    p.alignment = (
                        PP_ALIGN.RIGHT
                        if isinstance(value, (int, float))
                        else PP_ALIGN.LEFT
                    )
                    p.line_spacing = 1.25
                    for run in p.runs:
                        _type(run.font, size, self.colors.ink, not i)
                props = cell._tc.get_or_add_tcPr()
                for side in ("B", "T", "R", "L"):
                    line = OxmlElement("a:ln" + side)
                    line.set("w", str(int(Pt(1))))
                    if (side == "B" and i in (0, len(rows) - 1)) or (
                        side == "T" and not i
                    ):
                        fill = OxmlElement("a:solidFill")
                        rgb = OxmlElement("a:srgbClr")
                        rgb.set(
                            "val", self.colors.accent if not i else self.colors.rule
                        )
                        fill.append(rgb)
                        line.append(fill)
                    else:
                        line.append(OxmlElement("a:noFill"))
                    props.insert(0, line)
        return table

    def chart(
        self,
        slide,
        labels,
        series,
        x,
        y,
        w,
        h,
        *,
        kind="column",
        fmt="#,##0",
        title=None,
    ):
        types = {
            "column": XL_CHART_TYPE.COLUMN_CLUSTERED,
            "bar": XL_CHART_TYPE.BAR_CLUSTERED,
            "line": XL_CHART_TYPE.LINE_MARKERS,
            "pie": XL_CHART_TYPE.PIE,
        }
        if not labels or not series or (kind == "pie" and len(series) != 1):
            raise ValueError("Supply categories and values; pie accepts one series.")
        data = ChartData()
        data.categories = labels
        for name, values in series.items():
            if len(values) != len(labels):
                raise ValueError("Category and value counts must match.")
            data.add_series(name, values, number_format=fmt)
        chart = slide.shapes.add_chart(types[kind], *_box(x, y, w, h), data).chart
        props = OxmlElement("c:spPr")
        chart._chartSpace.insert_element_before(
            props, "c:txPr", "c:externalData", "c:printSettings", "c:extLst"
        )
        props.append(OxmlElement("a:noFill"))
        line = OxmlElement("a:ln")
        line.append(OxmlElement("a:noFill"))
        props.append(line)
        # A missing title becomes placeholder text in some browser readers.
        if title is None:
            title = " / ".join(series)
        chart.has_title = bool(title)
        if title:
            frame = chart.chart_title.text_frame
            frame.text = title
            _type(frame.paragraphs[0].runs[0].font, 16, self.colors.ink, True)
        chart.has_legend = len(series) > 1 or kind == "pie"
        _type(chart.font, 14, self.colors.ink)
        colors = self.colors.series
        for i, item in enumerate(chart.series):
            color = colors[i % len(colors)]
            if kind == "line":
                item.format.line.color.rgb = _color(color)
                _fill(item.marker.format.fill, color)
                item.marker.format.line.color.rgb = _color(color)
            elif kind == "pie":
                for j, point in enumerate(item.points):
                    _fill(point.format.fill, colors[j % len(colors)])
            else:
                _fill(item.format.fill, color)
                item.format.line.fill.background()
        if kind != "pie":
            for axis in (chart.category_axis, chart.value_axis):
                axis.has_major_gridlines = False
                axis.format.line.fill.background()
            chart.value_axis.visible = False
        plot_area = chart.plots[0]
        plot_area.has_data_labels = True
        labels = plot_area.data_labels
        labels.show_value = True
        labels.number_format = fmt
        labels.position = (
            XL_LABEL_POSITION.ABOVE if kind == "line" else XL_LABEL_POSITION.OUTSIDE_END
        )
        _type(labels.font, 14, self.colors.ink, True)
        return chart
