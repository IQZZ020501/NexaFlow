"""Exercise the shipped authoring libraries with the image's own fonts and readers."""

import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

import pymupdf
from openpyxl import Workbook, load_workbook
from pptx import Presentation

sys.path.extend(
    str(Path(__file__).resolve().parents[2] / "skills" / name / "scripts")
    for name in ("pptx", "documents", "spreadsheets", "pdf")
)
from design_kit import Design, plot
from doc_kit import Report as Word
from inspect_deck import inspect_deck
from office_design.preview import preview_office, preview_pdf
from office_design.web import check_html, page
from pdf_kit import Report as PDF
from sheet_kit import SheetDesign, save_calculated


def check_design(root):
    for family in ("Liberation Sans", "Noto Sans CJK SC"):
        matched = subprocess.check_output(
            ["fc-match", "-f", "%{family}", family], text=True
        )
        assert family in matched, matched
    title = "门店月报"
    rows = [("门店", "订单量"), ("滨江", 12), ("南园", 15)]
    names, values = zip(*rows[1:])
    slides = Presentation()
    slide = slides.slides.add_slide(slides.slide_layouts[6])
    d = Design()
    d.background(slide)
    d.icon(slide, "chart-column", 0.55, 0.8)
    d.text(slide, title, 1.2, 0.5, 8, 1, size=32)
    d.chart(slide, names, {"订单量": values}, 0.6, 2, 8, 4)
    slides.save(root / "sample.pptx")
    saved = Presentation(root / "sample.pptx")
    assert tuple(saved.slides[0].shapes[-1].chart.series[0].values) == values
    assert not inspect_deck(root / "sample.pptx")["warnings"]

    word = Word(title)
    word.doc.add_heading("门店订单", 1)
    word.callout("两家门店共收到 27 笔订单。")
    word.doc.add_page_break()
    word.table(rows, [2, 1])
    word.save(root / "sample.docx")

    book = Workbook()
    dashboard = book.active
    detail = book.create_sheet("明细")
    for row in rows:
        detail.append(row)
    sheet = SheetDesign()
    sheet.banner(dashboard, title)
    sheet.kpi(dashboard, "A3", "订单量", detail, "B2:B3", span=4)
    sheet.chart(dashboard, "A6", detail, 2, 3)
    sheet.detail(detail)
    path = root / "sample.xlsx"
    save_calculated(book, path)
    assert load_workbook(path, data_only=True).active["A4"].value == 27
    assert load_workbook(path).active["A4"].data_type == "f"

    png = root / "plot.png"
    plot(png, "ranking", names, values)
    report = PDF(title)
    report.heading("门店订单")
    report.figure(png, "订单量")
    report.table(rows[0], rows[1:])
    report.save(root / "sample.pdf")
    assert not check_html(
        page(title, "<main>订单量</main>", script="let orders=27"), syntax=True
    )

    for ext, expected in (("pptx", 1), ("docx", 3), ("xlsx", 2), ("pdf", 2)):
        render = preview_pdf if ext == "pdf" else preview_office
        info = render(root / f"sample.{ext}", root / ext, expect_cjk=True)
        assert (
            Path(info["contact_sheet"]).is_file() and info["page_count"] == expected
        ), info
        assert len(info["cjk_pages"]) == expected, info
        with pymupdf.open(info["pdf"]) as doc:
            texts = ["".join(p.get_text().split()) for p in doc]
            assert title in texts[0] and "南园" in texts[-1], texts
            assert all("###" not in t and "\ufffd" not in t for t in texts), texts
            if ext == "pptx":
                assert "订单量" in texts[0], texts
            if ext == "docx":
                assert texts[1].endswith("1/2") and texts[2].endswith("2/2"), texts
            if ext == "xlsx":
                assert "27" in texts[0], texts


if __name__ == "__main__":
    with TemporaryDirectory() as directory:
        check_design(Path(directory))
    print("OFFICE_DESIGN_OK")
