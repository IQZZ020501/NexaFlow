"""Conservative consistency checks on editable slide data. Never recalculate totals."""

import re
from unicodedata import normalize

_PROGRESS = {
    "实际完成",
    "实际完成率",
    "实际进度",
    "完成率",
    "完成进度",
    "actualprogress",
}
_STATUS = {"状态", "当前状态", "status"}
_NOT_STARTED = {"未启动", "未开始", "notstarted"}


def _compact(text):
    if len(text) > 160:
        return ""
    return "".join(normalize("NFKC", text).split()).casefold()


def _progress_issues(table, number):
    if not 2 <= len(table.rows) <= 100 or not 2 <= len(table.columns) <= 32:
        return
    rows = iter(table.rows)
    header = next(rows).cells
    if any(cell.is_merge_origin or cell.is_spanned for cell in header):
        return
    names = [_compact(cell.text) for cell in header]
    actual = [i for i, name in enumerate(names) if name in _PROGRESS]
    status = [i for i, name in enumerate(names) if name in _STATUS]
    if len(actual) != 1 or len(status) != 1:
        return
    for index, row in enumerate(rows, 2):
        cells = row.cells
        if len(cells) != len(header):
            continue
        progress, state = cells[actual[0]], cells[status[0]]
        if any(c.is_merge_origin or c.is_spanned for c in (progress, state)):
            continue
        value = _compact(progress.text)
        if not re.fullmatch(r"[0-9]{1,3}(?:\.[0-9]{1,6})?%", value):
            continue
        if float(value[:-1]) > 0 and _compact(state.text) in _NOT_STARTED:
            yield (
                f"Slide {number}: table row {index} shows actual progress {value} "
                f"with status '{state.text.strip()[:32]}'. Verify the status against the source."
            )


def _quarter(text):
    # Require an affirmative clause, not a forecast or a question.
    text = _compact(text)
    if re.search(r"预计|预期|预测|展望|假设|计划|力争|有望|能否|是否|\?", text):
        return
    match = re.search(
        r"(?:^|[,:;。])(?:q([1-4])|第([一二三四])季度)"
        r"(?:目标超额完成|超额完成目标)[。!.]?$",
        text,
    )
    if match:
        return int(match[1]) if match[1] else "一二三四".index(match[2]) + 1


def _points(cache):
    # Read only actual cached points. Never allocate from the declared ptCount.
    # At most twelve months, a point count and a format code.
    if cache is None or len(cache) > 14:
        return {}
    points = cache.findall("{*}pt")
    count = cache.find("{*}ptCount")
    if count is None or count.get("val") != str(len(points)):
        return {}
    if any(pt.get("formatCode") is not None for pt in points):
        return {}
    values = {pt.get("idx"): pt.findtext("{*}v", "") for pt in points}
    return values if set(values) == {str(i) for i in range(len(points))} else {}


def _monthly_peak(chart, quarter):
    series = chart._chartSpace.xpath("./c:chart/c:plotArea/*/c:ser")
    if len(series) != 1:
        return
    item = series[0]
    name = item.findtext("{*}tx/{*}strRef/{*}strCache/{*}pt/{*}v", "")
    if not re.fullmatch(r"(?:月度)?目标(?:达成|完成)率(?:\(%\))?", _compact(name)):
        return
    categories = _points(item.find("{*}cat/{*}strRef/{*}strCache"))
    cache = item.find("{*}val/{*}numRef/{*}numCache")
    values = _points(cache)
    if not categories or categories.keys() != values.keys():
        return
    # In Excel 0% scales 0.8 to 80%, while 0"%" displays 80 as 80%.
    fmt = cache.findtext("{*}formatCode", "")
    style = re.fullmatch(r'0(?:\.0+)?(%|"%"|\\%)', fmt)
    if not style:
        return
    scale = 100 if style[1] == "%" else 1
    monthly = {}
    for idx, label in categories.items():
        month = re.fullmatch(r"(0?[1-9]|1[0-2])月", _compact(label))
        if not month or not re.fullmatch(r"[0-9]{1,6}(?:\.[0-9]{1,18})?", values[idx]):
            return
        key = int(month[1])
        if key in monthly:
            return
        monthly[key] = float(values[idx]) * scale
    months = range(quarter * 3 - 2, quarter * 3 + 1)
    if all(month in monthly for month in months):
        return max(monthly[month] for month in months)


def content_warnings(slide, number):
    if len(slide.shapes) > 500:
        return
    charts, headings = [], []
    for shape in slide.shapes:
        if shape.has_table:
            yield from _progress_issues(shape.table, number)
        elif shape.has_chart:
            charts.append(shape)
        elif shape.has_text_frame and not shape.rotation:
            quarter = _quarter(shape.text)
            if quarter:
                headings.append((shape, quarter))
    if len(charts) != 1 or len(headings) != 1:
        return
    chart = charts[0]
    heading, quarter = headings[0]
    if (
        None in (heading.top, heading.height, chart.top)
        or heading.top + heading.height > chart.top
    ):
        return
    peak = _monthly_peak(chart.chart, quarter)
    if peak is not None and peak <= 100:
        yield (
            f"Slide {number}: heading claims Q{quarter} exceeded target, but charted "
            f"monthly attainment peaks at {peak:g}%. Verify the quarterly basis or describe the monthly data."
        )
