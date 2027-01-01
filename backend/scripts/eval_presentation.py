"""Read only linked Office parts. Never fetch external references or run macros."""

import posixpath
from io import BytesIO
from pathlib import PurePosixPath
from xml.etree import ElementTree
from zipfile import ZipFile

from app.domain.agents.evaluation_files import ChartSeries, TableRow

DRAW = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
WORD = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
CHART = "{http://schemas.openxmlformats.org/drawingml/2006/chart}"
PPT = "{http://schemas.openxmlformats.org/presentationml/2006/main}"
RID = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"


def xml(archive, path):
    data = archive.read(path)
    if b"<!DOCTYPE" in data.upper() or b"<!ENTITY" in data.upper() or b"\x00" in data:
        raise ValueError("Unsupported XML declaration or encoding.")
    return ElementTree.fromstring(data)


def table_rows(root, slide=None):
    ns = WORD if slide is None else DRAW
    for row in root.iter(ns + "tr"):
        cells = tuple(
            "".join(t.text or "" for t in cell.iter(ns + "t")).strip()
            for cell in row.findall(ns + "tc")
        )
        yield TableRow(slide, cells)


def _links(archive, path, kind):
    part = PurePosixPath(path)
    relationships = xml(archive, str(part.parent / "_rels" / (part.name + ".rels")))
    return {
        link.attrib["Id"]: posixpath.normpath(
            posixpath.join(str(part.parent), link.attrib["Target"])
        ).lstrip("/")
        for link in relationships
        if link.get("TargetMode", "Internal") == "Internal"
        and link.get("Type", "").endswith("/" + kind)
    }


def _points(root):
    if root is None:
        return ()
    points = list(root.iter(CHART + "pt"))
    if not 1 <= len(points) <= 100:
        return ()
    data = {int(pt.attrib["idx"]): pt.findtext(CHART + "v", "") for pt in points}
    if set(data) != set(range(len(points))):
        return ()
    return tuple(data[i] for i in range(len(points)))


def _source_matches(book, field, cached):
    """Compare a bounded one-dimensional chart range without evaluating formulas."""
    from openpyxl.utils.cell import range_to_tuple

    reference = field.findtext(f".//{CHART}f")
    if not reference or len(reference) > 160:
        return False
    try:
        name, (left, top, right, bottom) = range_to_tuple(reference)
    except ValueError:
        return False
    name = name.replace("''", "'")
    if (
        name not in book.sheetnames
        or None in (left, top, right, bottom)
        or not 1 <= left <= right <= 16384
        or not 1 <= top <= bottom <= 1048576
        or (left != right and top != bottom)
        or (right - left + 1) * (bottom - top + 1) != len(cached)
    ):
        return False
    rows = book[name].iter_rows(
        min_row=top,
        max_row=bottom,
        min_col=left,
        max_col=right,
        values_only=True,
    )
    cells = tuple(value for row in rows for value in row)
    return cells == cached and not any(isinstance(v, bool) for v in cells)


def _series(archive, path, number):
    from openpyxl import load_workbook

    chart = xml(archive, path)
    source = chart.find(CHART + "externalData")
    if source is None:
        return
    workbook = _links(archive, path, "package").get(source.get(RID))
    if not workbook or not workbook.endswith(".xlsx") or workbook not in archive.NameToInfo:
        return
    stream = BytesIO(archive.read(workbook))
    with ZipFile(stream) as nested:
        members = nested.infolist()
        if (
            len(members) > 256
            or sum(item.file_size for item in members) > 8 * 1024 * 1024
            or len(set(nested.namelist())) != len(members)
        ):
            raise ValueError("Chart workbook exceeds evaluation limits.")
    series_list = list(chart.iter(CHART + "ser"))
    if len(series_list) > 50:
        raise ValueError("Too many chart series.")
    book = load_workbook(stream, read_only=True, keep_links=False)
    try:
        for series in series_list:
            name = series.findtext(f"{CHART}tx//{CHART}v", "")
            labels, data = series.find(CHART + "cat"), series.find(CHART + "val")
            categories, values = _points(labels), tuple(map(float, _points(data)))
            if not categories or len(categories) != len(values):
                continue
            if not _source_matches(book, labels, categories) or not _source_matches(
                book, data, values
            ):
                continue
            title = series.find(CHART + "tx")
            if (
                title is not None
                and title.find(f".//{CHART}f") is not None
                and not _source_matches(book, title, (name,))
            ):
                continue
            fmt = data.findtext(f".//{CHART}formatCode", "")
            yield ChartSeries(number, name, categories, values, fmt)
    finally:
        book.close()


def inspect_slides(archive, expected, limit):
    path = "ppt/presentation.xml"
    order = xml(archive, path).findall(f"{PPT}sldIdLst/{PPT}sldId")
    if not 1 <= len(order) <= 500:
        raise ValueError("Invalid slide count.")
    links = _links(archive, path, "slide")
    pages, rows, series = [], set(), set()
    seen = set()
    for number, item in enumerate(order, 1):
        slide = links[item.attrib[RID]]
        if slide in seen:
            raise ValueError("Repeated slide reference.")
        seen.add(slide)
        root = xml(archive, slide)
        page = "\n".join("".join(p.itertext()) for p in root.iter(DRAW + "p"))[:limit]
        pages.append(page)
        limit = max(0, limit - len(page) - 1)
        if expected.table_rows:
            rows.update(table_rows(root, number))
        if any(s.slide == number for s in expected.chart_series) and (
            charts := root.findall(".//" + CHART + "chart")
        ):
            chart_links = _links(archive, slide, "chart")
            for ref in charts:
                chart = chart_links.get(ref.get(RID))
                if chart and chart not in seen:
                    seen.add(chart)
                    series.update(_series(archive, chart, number))
    return pages, rows, series
