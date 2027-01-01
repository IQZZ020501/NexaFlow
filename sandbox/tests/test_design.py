"""Office authoring, preview and HTML checks on real, editable files."""

import os
import shutil
import tempfile
import unittest
from io import BytesIO
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

import pymupdf
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from openpyxl import Workbook, load_workbook
from PIL import Image
from pptx import Presentation

from ..runtime.artifact_check import inspect_artifact
from ..skills.documents.scripts.doc_kit import Report as Word
from ..skills.office_design.preview import preview_pdf
from ..skills.office_design.theme import icon_names, icon_png, palette
from ..skills.office_design.web import check_html, page
from ..skills.pdf.scripts.pdf_kit import Report as PDF
from ..skills.pdf.scripts.pdf_kit import text_box
from ..skills.pptx.scripts.design_kit import Design, plot, text_height, text_width
from ..skills.pptx.scripts.inspect_deck import inspect_deck
from ..skills.spreadsheets.scripts.sheet_kit import (
    INTEGER,
    SheetDesign,
    save_calculated,
)

IMAGE = Path("/opt/nexaflow/skills").is_dir()


class DesignTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)

    def test_theme_icon_and_widths(self):
        for name in ("ocean", "jade", "clay", "night", "mono"):
            c = palette(name, "#0022dd")
            self.assertEqual(c.series[0], "0022DD")
            self.assertNotEqual(c.paper, c.ink)
            self.assertEqual(c.on_accent, "FFFFFF")
        with self.assertRaises(ValueError):
            palette(accent="url(...)")
        self.assertGreaterEqual(len(icon_names()), 40)
        with Image.open(icon_png("chart-line")) as image:
            self.assertEqual(image.mode, "RGBA")
        self.assertGreater(text_width("报告", 12), text_width("ii", 12))
        self.assertEqual(text_height("中文\n报告", 24, 12, 1.25), 30)
        self.assertEqual(text_height("中文报告", 12, 12, 1.25), 60)

    def test_slide_review_agrees_with_unprivileged_export(self):
        deck = Presentation()
        slide = deck.slides.add_slide(deck.slide_layouts[6])
        kit = Design("night")
        kit.panel(slide, 0, 0, 8, 5, stripe="left")
        kit.text(slide, "里程碑", 1, 1, 6, 1, name="heading")
        kit.text(slide, "多行文字" * 15, 1.5, 1.2, 2, 0.5, name="details")
        path = self.root / "report.pptx"
        deck.save(path)
        report = inspect_deck(path)
        issues = report["warnings"]
        self.assertEqual(len(issues), 2)
        self.assertIn("overflow", issues[0])
        self.assertIn("overlap", issues[1])
        self.assertIn("heading", issues[1])
        exported = inspect_artifact(path.name, path.read_bytes())
        self.assertEqual(exported["status"], "passed")
        self.assertEqual(exported["warnings"], issues)
        with ZipFile(path) as archive:
            xml = archive.read("ppt/slides/slide1.xml")
            self.assertIn(b'a:ea typeface="Noto Sans CJK SC"', xml)
            self.assertIn(b'a:latin typeface="Liberation Sans"', xml)

    def test_slide_content_review_agrees_with_export_before_and_after_repair(self):
        deck = Presentation()
        kit = Design()
        slide = deck.slides.add_slide(deck.slide_layouts[6])
        table = kit.table(
            slide,
            [
                ["计划完成", "实际完成", "状态"],
                ["20%", "0%", "未启动"],
                ["20%", "15%", "未启动"],
            ],
            1,
            2,
            [2, 2, 2],
        )
        slide = deck.slides.add_slide(deck.slide_layouts[6])
        title = kit.text(slide, "月度达成率稳步提升，Q3 目标超额完成", 0.5, 0.3, 9, 1)
        kit.chart(
            slide,
            ["6月", "7月", "8月", "9月"],
            {"月度目标达成率（%）": [110, 80, 84, 89]},
            1,
            2,
            8,
            4,
            fmt='0"%"',
        )
        path = self.root / "review.pptx"

        def review():
            deck.save(path)
            issues = inspect_deck(path)["warnings"]
            exported = inspect_artifact(path.name, path.read_bytes())
            self.assertEqual(exported["status"], "passed")
            self.assertEqual(exported["warnings"], issues)
            return issues

        issues = review()
        self.assertEqual(len(issues), 2)
        self.assertRegex(issues[0], "Slide 1: .*row 3.*15%.*未启动")
        self.assertRegex(issues[1], "Slide 2: .*Q3.*89%")
        table.cell(2, 2).text = "进行中"
        title.text = "第三季度月度目标达成率从 80% 升至 89%"
        self.assertEqual(review(), [])

    def test_slide_review_requires_unambiguous_progress_and_quarter_data(self):
        deck = Presentation()
        kit = Design()
        slide = deck.slides.add_slide(deck.slide_layouts[6])
        kit.table(slide, [["计划进度", "状态"], ["50%", "未开始"]], 1, 1, [2, 2])
        kit.table(
            slide, [["实际进度", "状态"], [" ５．５ ％ ", "未开始"]], 1, 3, [2, 2]
        )
        kit.table(
            slide,
            [["实际进度", "完成率", "状态"], ["0%", "5%", "未开始"]],
            1,
            5,
            [2, 2, 2],
        )
        claim = "第二季度超额完成目标"
        months = ["4月", "5月", "6月"]
        rates = {"目标达成率": [0.8, 0.9, 1]}
        for heading, labels, series in [
            (claim, months, rates),
            (claim, months, {"目标达成率": [0.8, 0.9, 1.01]}),
            (claim, months, {"增长率": [0.8, 0.9, 1]}),
            (claim, months, {**rates, "其他": [1, 2, 3]}),
            (claim, ["3月", "4月", "5月"], rates),
            (claim, ["4月", "5月", "5月"], rates),
            (claim, months, {"目标达成率": [0.8, None, 1]}),
            ("预计" + claim, months, rates),
            ("预测：" + claim, months, rates),
            (claim + "？", months, rates),
            ("Q2 目标未超额完成", months, rates),
        ]:
            slide = deck.slides.add_slide(deck.slide_layouts[6])
            kit.text(slide, heading, 0.5, 0.3, 9, 1)
            kit.chart(slide, labels, series, 1, 2, 8, 4, fmt="0.0%")
        path = self.root / "edge-cases.pptx"
        deck.save(path)
        issues = inspect_deck(path)["warnings"]
        self.assertEqual(len(issues), 2, issues)
        self.assertRegex(issues[0], "Slide 1: .*5.5%.*未开始")
        self.assertRegex(issues[1], "Slide 2: .*Q2.*100%")

    def test_slide_review_skips_ambiguous_units_and_incomplete_chart_caches(self):
        deck = Presentation()
        kit = Design()
        for fmt in ("General", "0%", '0"%"'):
            slide = deck.slides.add_slide(deck.slide_layouts[6])
            kit.text(slide, "Q1 目标超额完成", 0.5, 0.3, 9, 1)
            chart = kit.chart(
                slide,
                ["1月", "2月", "3月"],
                {"目标达成率": [0.8, 0.9, 0.95]},
                1,
                2,
                8,
                4,
                fmt=fmt,
            )
            cache = chart._chartSpace.xpath(".//c:val/c:numRef/c:numCache")[0]
            if fmt == "0%":
                cache.find("{*}ptCount").set("val", "1000000000")
            elif fmt == '0"%"':
                cache.find("{*}pt").set("formatCode", "0%")
        path = self.root / "incomplete.pptx"
        deck.save(path)
        self.assertEqual(inspect_deck(path)["warnings"], [])

    def test_slide_panel_keeps_legacy_calls_borderless(self):
        deck = Presentation()
        kit = Design()
        for side in (None, "left", "top"):
            slide = deck.slides.add_slide(deck.slide_layouts[6])
            kit.panel(slide, 1, 1, 5, 2, stripe=side)
        path = self.root / "panels.pptx"
        deck.save(path)
        for slide in Presentation(path).slides:
            self.assertEqual(len(slide.shapes), 1)
            box = slide.shapes[0]
            self.assertEqual(str(box.fill.fore_color.rgb), kit.colors.soft)
            self.assertTrue(box._element.xpath("./p:spPr/a:ln/a:noFill"))

    def test_word_callout_retains_tint_without_decorative_rules(self):
        report = Word("履约复盘")
        report.callout("先查北港和东街")
        path = self.root / "callout.docx"
        report.save(path)
        doc = Document(path)
        cell = doc.tables[0].cell(0, 0)
        self.assertEqual(cell._tc.xpath(".//w:shd/@w:fill"), [report.tint])
        self.assertFalse(cell._tc.xpath(".//w:tcBorders"))
        self.assertFalse(doc._element.xpath(".//w:pBdr"))
        self.assertFalse(doc.sections[-1].header._element.xpath(".//w:pBdr"))

    def test_pdf_cover_and_callout_have_no_extra_strokes_or_bars(self):
        report = PDF("履约复盘")
        report.callout("先查北港和东街")
        path = self.root / "callout.pdf"
        report.save(path)
        with pymupdf.open(path) as doc:
            self.assertEqual(len(doc), 2)
            self.assertIn("先查北港和东街", doc[1].get_text())
            for page in doc:
                # Story may paint borders as narrow filled paths instead of strokes.
                for drawing in page.get_drawings():
                    rect = drawing["rect"]
                    self.assertGreater(min(rect.width, rect.height), 5)
            self.assertTrue(
                any(item["rect"].height < 100 for item in doc[1].get_drawings())
            )

    def test_editable_slide_primitives(self):
        deck = Presentation()
        d = Design()
        s = deck.slides.add_slide(deck.slide_layouts[6])
        d.background(s)
        d.badge(s, "本月", 0.5, 0.5, 1.2)
        d.kpi(s, "门店", "12", 0.5, 1.3)
        d.timeline(s, ["采集", "发布"], 6, 1, 4, vertical=True)
        d.table(s, [["指标", "值"], ["履约", 17]], 0.5, 4, [3, 4])
        for kind in ("column", "line", "pie", "bar"):
            s = deck.slides.add_slide(deck.slide_layouts[6])
            d.chart(s, ["南", "北"], {"收入": [3, 5]}, 1, 1, 8, 4, kind=kind)
        path = self.root / "report.pptx"
        deck.save(path)
        report = inspect_deck(path)
        self.assertEqual(report["warnings"], [])
        self.assertEqual(report["package"]["chart_parts"], 4)
        slides = Presentation(path).slides
        self.assertEqual(slides[0].shapes[-1].table.cell(1, 1).text, "17")
        for s in list(slides)[1:]:
            chart = s.shapes[0].chart
            self.assertEqual(chart.chart_title.text_frame.text, "收入")
            self.assertTrue(chart.plots[0].data_labels.show_value)
            self.assertEqual(tuple(chart.series[0].values), (3, 5))

    def test_word_table_geometry_and_fields(self):
        report = Word("月报", metadata={"周期": "本月"})
        report.doc.add_heading("结论", 1)
        report.callout("超过目标")
        path = self.root / "monthly.docx"
        report.save(path)
        report.table([["项", "说明", "量"], ["进度", "按计划", 10]], [1, 4, 1])
        report.save(path)
        doc = Document(path)
        self.assertEqual(len(doc.sections), 2)
        self.assertIn("w:lastRenderedPageBreak", doc._element.xml)
        self.assertTrue(doc.styles["Heading 1"].paragraph_format.keep_with_next)
        self.assertEqual(doc.styles["Normal"].font.size.pt, 10.5)
        table = doc.tables[-1]
        self.assertGreater(table.columns[1].width, 3 * table.columns[0].width)
        for j, col in enumerate(table.columns):
            self.assertEqual(table.cell(1, j).width, col.width)
        self.assertEqual(
            table.cell(1, 2).paragraphs[0].alignment, WD_ALIGN_PARAGRAPH.RIGHT
        )
        self.assertIn("w:tblHeader", table._tbl.xml)
        self.assertIn("w:cantSplit", table._tbl.xml)
        self.assertIn("w:tcMar", table._tbl.xml)
        self.assertEqual(doc._element.xml.count("NFReportEnd"), 1)
        self.assertIn("NFReportEnd", table.cell(1, 2)._tc.xml)
        xml = doc.sections[1].footer._element.xml
        self.assertIn('w:instr="PAGE"', xml)
        self.assertIn('w:instr="PAGEREF NFReportEnd"', xml)
        self.assertIn(
            "NUMPAGES", Word("短报", cover=False).doc.sections[0].footer._element.xml
        )

    def test_sheet_formulas_format_and_chart_sources(self):
        book = Workbook()
        summary = book.active
        data = book.create_sheet("南'区")
        data.append(["门店名称", "数量"])
        data.append(["中山路北口新店", 20])
        data.append(["合计", "=SUM(B2:B2)"])
        d = SheetDesign("mono")
        d.detail(data, formats={"B": INTEGER}, totals=(3,))
        d.highlight(data, "B2", "share")
        d.highlight(data, "B2", "growth")
        d.highlight(data, "A2", {"正常": ("002244", "EEEEEE")})
        d.banner(summary, "=1+1")
        d.kpi(summary, "A3", "合计", data, "B2:B2")
        with self.assertRaises(ValueError):
            d.kpi(summary, "B3", "值", data, "Other!B2")
        for anchor, kind in zip(["A6", "A28", "A50"], ["column", "pie", "line"]):
            d.chart(summary, anchor, data, 2, 2, kind=kind)
        stream = BytesIO()
        book.save(stream)
        saved = load_workbook(stream)
        self.assertEqual(saved.active["A1"].data_type, "s")
        self.assertEqual(saved.active["A4"].value, "=SUM('南''区'!B2)")
        self.assertEqual(len(saved.active._charts), 3)
        detail = saved[data.title]
        self.assertEqual(detail.page_setup.fitToWidth, 1)
        self.assertEqual(detail.auto_filter.ref, "A1:B2")
        self.assertEqual(detail.freeze_panes, "A2")
        self.assertGreaterEqual(detail.column_dimensions["A"].width, 19)
        self.assertEqual(detail["B3"].border.bottom.style, "double")
        self.assertEqual(len(detail.conditional_formatting), 2)
        self.assertEqual(detail["B3"].value, "=SUM(B2:B2)")

    @unittest.skipUnless(
        IMAGE, "Runs with the actual Calc engine in the execution image"
    )
    def test_numeric_cache_preserves_original_formula_and_rejects_errors(self):
        book = Workbook()
        sheet = book.active
        sheet["A1"] = "=7*6"
        path = self.root / "calculated.xlsx"
        save_calculated(book, path)
        self.assertEqual(load_workbook(path).active["A1"].value, "=7*6")
        self.assertEqual(load_workbook(path, data_only=True).active["A1"].value, 42)
        original = path.read_bytes()
        sheet["A1"] = "=1/0"
        with self.assertRaisesRegex(ValueError, "A1"):
            save_calculated(book, path)
        self.assertEqual(path.read_bytes(), original)

    @unittest.skipUnless(IMAGE, "Runs with the execution image's CJK fonts")
    def test_offline_charts(self):
        home = patch.dict(os.environ, HOME=str(self.root))
        home.start()
        self.addCleanup(home.stop)
        for kind in ("waterfall", "ranking", "radar", "dual"):
            path = self.root / (kind + ".png")
            plot(
                path,
                kind,
                ["春", "夏", "秋"],
                [10, 8, 16],
                secondary=[1, 3, 5],
                units=("件", "元"),
            )
            with Image.open(path) as chart:
                self.assertAlmostEqual(chart.info["dpi"][0], 300, places=1)
                self.assertEqual(chart.mode, "RGBA")

    def test_story_paginates_chinese_and_repeats_table_headers(self):
        report = PDF("月报")
        report.heading("业务摘要")
        report.paragraph("普通中文段落。" * 380 + "结束")
        report.heading("分店流水")
        report.table(["门店", "数量"], [[f"甲{i:03}", i] for i in range(65)])
        path = self.root / "sales.pdf"
        report.save(path)
        self.assertLess(path.stat().st_size, 5 * 1024 * 1024)
        with pymupdf.open(path) as doc:
            texts = ["".join(p.get_text().split()) for p in doc]
            self.assertNotIn("第1/", texts[0])
            self.assertIn("结束", "".join(texts))
            # A phrase may break across pages. Remove running headers and
            # footers before rejoining the lines in the body.
            body = "".join(
                p.get_text(clip=pymupdf.Rect(54, 54, 541, 799)).replace("\n", "")
                for p in doc
            )
            self.assertIn("普通中文段落。" * 380 + "结束", body)
            self.assertGreater(sum("门店" in text for text in texts), 1)
            for i in range(65):
                self.assertEqual(sum(f"甲{i:03}" in text for text in texts), 1)
            for i, text in enumerate(texts[1:], 1):
                self.assertIn(f"第{i}/{len(doc) - 1}页", text)
                if "甲" in text:
                    self.assertIn("门店", text)
                if "分店流水" in text:
                    self.assertIn("甲000", text)

    def test_missing_title_font_after_visible_body_fails_preview_and_export(self):
        path = self.root / "handover.pdf"
        with pymupdf.open() as doc:
            page = doc.new_page()
            for row in range(6):
                page.insert_text(
                    (45, 100 + row * 20), "普通正文正常可见，交接地点为南仓，数量四十八件。",
                    fontname="china-s", fontsize=12,
                )
            font = page.insert_font(fontname="CN", fontbuffer=pymupdf.Font("cjk").buffer)
            page.draw_rect((35, 25, 190, 78), fill=(0.94, 0.97, 0.96), color=None)
            page.insert_text((45, 60), "交接单", fontname="CN", fontsize=24)
            page.insert_text((45, 270), "隐藏识别文字", fontname="CN", render_mode=3)
            doc.subset_fonts()
            visible = doc.tobytes(garbage=4, deflate=True)
            # Preserve ToUnicode but map the embedded font's CIDs to its space glyph.
            descendant = int(doc.xref_get_key(font, "DescendantFonts")[1][1:].split()[0])
            mapping = doc.get_new_xref()
            doc.update_object(mapping, "<<>>")
            doc.update_stream(mapping, b"\x00\x01" * 65536)
            doc.xref_set_key(descendant, "CIDToGIDMap", f"{mapping} 0 R")
            broken = doc.tobytes(garbage=4, deflate=True)
        for content, expected in ((broken, "failed"), (visible, "passed")):
            path.write_bytes(content)
            with pymupdf.open(path) as doc:
                self.assertIn("交接单", doc[0].get_text())
                title = doc[0].get_pixmap(clip=pymupdf.Rect(40, 30, 180, 75))
                self.assertEqual(title.color_topusage()[0] == 1, expected == "failed")
            result = inspect_artifact(path.name, content)
            report = preview_pdf(path, self.root / "handover", expect_cjk=True)
            self.assertEqual(result["status"], expected, result)
            if expected == "failed":
                self.assertIn("CJK", result["error"])
                self.assertIn("Page 1", result["error"])
                self.assertIn(report["warnings"][0], result["error"])
            else:
                self.assertEqual(report["warnings"], [])

    def test_preview_contact_sheet_flags_blanks_and_widths(self):
        path = self.root / "sample.pdf"
        with pymupdf.open() as doc:
            doc.new_page()
            doc.new_page().insert_text((45, 55), "Total ###")
            doc.save(path)
        original = path.read_bytes()
        report = preview_pdf(path, self.root / "preview", expect_cjk=True)
        self.assertEqual(path.read_bytes(), original)
        self.assertEqual(report["visual_review"], "not_performed")
        self.assertEqual(len(report["images"]), 2)
        self.assertEqual(Path(report["contact_sheet"]).name, "contact-sheet.png")
        with Image.open(report["contact_sheet"]) as contact:
            self.assertLessEqual(max(contact.size), 1600)
        for problem in ("blank page", "###", "No extractable"):
            self.assertIn(problem, str(report["warnings"]))
        with pymupdf.open() as doc:
            p = doc.new_page()
            with self.assertRaisesRegex(ValueError, "overflow"):
                text_box(p, (20, 20, 28, 28), "标题")
            with self.assertRaisesRegex(ValueError, "outside"):
                text_box(p, (-12, 10, 120, 50), "标题")

    def test_html_review_is_static_and_compatible_with_chat(self):
        html = page(
            "<示例>",
            '<main class="split"><img alt="" src="data:image/png;base64,AA=="></main>',
            script='throw Error("must never execute")',
        )
        self.assertIn("&lt;示例&gt;", html)
        self.assertIn("prefers-reduced-motion", html)
        self.assertEqual(check_html(html, syntax=shutil.which("node") is not None), [])
        bad = b'<img id="a" src="image.png"><iframe id="a"></iframe><script>fetch("/")</script>'
        report = inspect_artifact("page.html", bad)
        self.assertEqual(report["status"], "passed")
        self.assertIn("html_offline_preview", report["checks"])
        for issue in ("alt", "relative", "Duplicate", "frame", "Network", "viewport"):
            self.assertIn(issue, str(report["warnings"]))
        if shutil.which("node"):
            self.assertIn(
                "node --check",
                str(check_html(page("t", "", script="let !;"), syntax=True)),
            )
