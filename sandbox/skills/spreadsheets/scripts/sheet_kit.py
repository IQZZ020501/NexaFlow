"""Composable Excel summary and detail styles. Pass only new sheets or new ranges."""

import sys
import tempfile
from math import isfinite
from pathlib import Path
from unicodedata import east_asian_width
from zipfile import ZipFile

from lxml import etree
from openpyxl import load_workbook
from openpyxl.chart import BarChart, LineChart, PieChart, Reference
from openpyxl.chart.series import DataPoint
from openpyxl.formatting.rule import CellIsRule, DataBarRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter, quote_sheetname
from openpyxl.worksheet.cell_range import CellRange

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from office_design.preview import convert_office
from office_design.theme import CJK, palette

MONEY = "#,##0.00"
PERCENT = "0.0%"
INTEGER = "#,##0"
DATE = "yyyy-mm-dd"


def save_calculated(workbook, path):
    """New, numeric-formula workbooks only. Retain openpyxl charts and styles."""
    if workbook.vba_archive or workbook._external_links or workbook.chartsheets:
        raise ValueError("Use a new workbook without links, macros or chart sheets.")
    with tempfile.TemporaryDirectory() as temporary:
        root = Path(temporary)
        source = root / "draft.xlsx"
        workbook.save(source)
        converted = root / "calc"
        converted.mkdir()
        cached = load_workbook(
            convert_office(source, converted, recalculate=True),
            data_only=True,
            keep_links=False,
        )
        # Only take numeric results from the converted copy. Calc can rewrite
        # formulas, chart styling, filters and print settings on round-trip.
        with ZipFile(source) as src, ZipFile(root / "final.xlsx", "w") as dst:
            sheets = {sheet.path.lstrip("/"): sheet.title for sheet in workbook}
            for entry in src.infolist():
                data = src.read(entry)
                if entry.filename in sheets:
                    cells = cached[sheets[entry.filename]]
                    tree = etree.fromstring(data)
                    for formula in tree.findall(".//{*}c/{*}f"):
                        cell = formula.getparent()
                        address = cell.get("r")
                        value = cells[address].value
                        slot = cell.find("{*}v")
                        if (
                            slot is None
                            or type(value) not in (int, float)
                            or not isfinite(value)
                        ):
                            raise ValueError(
                                f"Check numeric formula at {cells.title}!{address}: {value!r}"
                            )
                        slot.text = str(value)
                    data = etree.tostring(tree)
                dst.writestr(entry, data)
        Path(path).write_bytes((root / "final.xlsx").read_bytes())


def _fill(color):
    return PatternFill("solid", fgColor="FF" + color)


def _width(text):
    return max(
        sum(2 if east_asian_width(c) in "WF" else 1 for c in line)
        for line in str(text).split("\n")
    )


def _cell(cell, text, size, fg, bg, *, bold=False, align="left"):
    cell.value = text
    # A label or imported string is data, never an expression.
    if isinstance(text, str):
        cell.data_type = "s"
    cell.font = Font(name=CJK, size=size, bold=bold, color="FF" + fg)
    cell.fill = _fill(bg)
    cell.alignment = Alignment(horizontal=align, vertical="center", indent=1)


class SheetDesign:
    def __init__(self, theme="ocean", accent=None):
        self.colors = palette(theme, accent)
        self.dark = theme == "night"

    def setup(self, sheet):
        sheet.sheet_view.showGridLines = False
        sheet.sheet_properties.pageSetUpPr.fitToPage = True
        sheet.page_setup.orientation = "landscape"
        sheet.page_setup.paperSize = sheet.PAPERSIZE_A4
        sheet.page_setup.fitToWidth = 1
        sheet.page_setup.fitToHeight = 0
        sheet.print_options.horizontalCentered = True

    def banner(self, sheet, title, *, columns=8, row=1):
        self.setup(sheet)
        sheet.merge_cells(
            start_row=row, start_column=1, end_row=row, end_column=columns
        )
        sheet.row_dimensions[row].height = 46
        _cell(
            sheet.cell(row, 1), title, 19, self.colors.paper, self.colors.ink, bold=True
        )

    def kpi(
        self,
        sheet,
        anchor,
        label,
        source,
        cell_range,
        *,
        function="SUM",
        fmt=INTEGER,
        span=2,
    ):
        """Create a formula from a sheet object and an A1 range, never from imported text."""
        if function not in ("SUM", "AVERAGE", "COUNT", "MAX", "MIN"):
            raise ValueError("Unsupported KPI operation.")
        address = CellRange(cell_range)
        if address.title or address.min_row is None or address.min_col is None:
            raise ValueError("Use a local cell range such as B2:B6.")
        row, col = sheet[anchor].row, sheet[anchor].column
        c = self.colors
        for offset in range(2):
            sheet.merge_cells(
                start_row=row + offset,
                end_row=row + offset,
                start_column=col,
                end_column=col + span - 1,
            )
            sheet.row_dimensions[row + offset].height = 24 if not offset else 38
        _cell(sheet[anchor], label, 11, c.muted, c.soft)
        value = sheet.cell(row + 1, col)
        _cell(value, None, 19, c.ink, c.soft, bold=True)
        value.value = f"={function}({quote_sheetname(source.title)}!{address.coord})"
        value.number_format = fmt
        return value

    def detail(self, sheet, *, header=1, formats=None, totals=()):
        """Style a contiguous detail table starting in A. Column keys are letters."""
        self.setup(sheet)
        c = self.colors
        formats = formats or {}
        last = sheet.max_row
        while last in totals:
            last -= 1
        sheet.freeze_panes = f"A{header + 1}"
        sheet.auto_filter.ref = f"A{header}:{get_column_letter(sheet.max_column)}{last}"
        sheet.print_title_rows = f"{header}:{header}"
        widths = {}
        for row in sheet.iter_rows(min_row=header):
            index = row[0].row
            heading = index == header
            total = index in totals
            sheet.row_dimensions[index].height = 30 if heading else 23
            for cell in row:
                key = cell.column_letter
                if not heading and key in formats:
                    cell.number_format = formats[key]
                numeric = cell.data_type in ("f", "n", "d") and cell.value is not None
                if heading:
                    numeric = key in formats
                bg = (
                    c.ink
                    if heading
                    else c.rule
                    if total
                    else c.soft
                    if (index - header) % 2 == 0
                    else c.paper
                )
                cell.font = Font(
                    name=CJK,
                    size=11 if heading else 10,
                    bold=heading or total,
                    color="FF" + (c.paper if heading else c.ink),
                )
                cell.fill = _fill(bg)
                if total:
                    cell.border = Border(
                        top=Side(style="thin", color=c.muted),
                        bottom=Side(style="double", color=c.ink),
                    )
                display = "" if cell.value is None else str(cell.value)
                width = 16 if cell.data_type == "f" else _width(display)
                if numeric and not heading:
                    width = max(width, 12)
                    if isinstance(cell.value, (int, float)):
                        width = max(width, len(f"{cell.value:,.2f}"))
                widths[key] = max(widths.get(key, 0), min(56, width + 5))
                cell.alignment = Alignment(
                    horizontal="right" if numeric else "left",
                    vertical="center",
                    indent=1,
                    wrap_text=not numeric,
                )
                if not numeric and (width > 51 or "\n" in display):
                    lines = sum(
                        1 + max(0, _width(line) - 1) // 51
                        for line in display.split("\n")
                    )
                    sheet.row_dimensions[index].height = max(
                        sheet.row_dimensions[index].height, min(400, 20 * lines + 6)
                    )
        for key, width in widths.items():
            sheet.column_dimensions[key].width = max(12, width)

    def highlight(self, sheet, cells, kind):
        add = sheet.conditional_formatting.add
        if kind == "share":
            add(
                cells,
                DataBarRule(
                    start_type="num",
                    start_value=0,
                    end_type="num",
                    end_value=1,
                    color="FF" + self.colors.rule,
                    showValue=True,
                ),
            )
        elif kind == "growth":
            up, down = ("77EAC4", "FFAB9C") if self.dark else ("007049", "AC3026")
            for op, color in (("greaterThan", up), ("lessThan", down)):
                add(
                    cells,
                    CellIsRule(
                        operator=op,
                        formula=["0"],
                        font=Font(color="FF" + color, bold=True),
                    ),
                )
        elif isinstance(kind, dict):
            for label, (fg, bg) in kind.items():
                text = '"' + label.replace('"', '""') + '"'
                add(
                    cells,
                    CellIsRule(
                        operator="equal",
                        formula=[text],
                        font=Font(color="FF" + fg),
                        fill=_fill(bg),
                    ),
                )
        else:
            raise ValueError("Choose share, growth or a status color mapping.")

    def chart(
        self,
        sheet,
        anchor,
        source,
        column,
        end,
        *,
        header=1,
        category=1,
        kind="column",
        title=None,
        width=15,
        height=8,
    ):
        if end <= header:
            raise ValueError("A chart needs at least one row after the header.")
        chart = {"column": BarChart, "line": LineChart, "pie": PieChart}[kind]()
        chart.add_data(
            Reference(source, min_col=column, min_row=header, max_row=end),
            titles_from_data=True,
        )
        chart.set_categories(
            Reference(source, min_col=category, min_row=header + 1, max_row=end)
        )
        chart.title = title
        chart.width, chart.height = width, height
        series = chart.series[0]
        if kind == "pie":
            for i in range(end - header):
                point = DataPoint(idx=i)
                point.graphicalProperties.solidFill = self.colors.series[
                    i % len(self.colors.series)
                ]
                series.data_points.append(point)
        else:
            chart.legend = None
            chart.y_axis.majorGridlines = None
            if kind == "line":
                series.graphicalProperties.line.solidFill = self.colors.accent
                series.graphicalProperties.line.width = 28575
                series.marker.symbol = "circle"
                series.marker.size = 6
                series.marker.graphicalProperties.solidFill = self.colors.accent
            else:
                series.graphicalProperties.solidFill = self.colors.accent
                series.graphicalProperties.line.noFill = True
                chart.gapWidth = 65
        sheet.add_chart(chart, anchor)
        return chart
