"""File delivery checks exercise real parsers and the bounded child protocol."""

import hashlib
import json
import subprocess
import unittest
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
from xml.etree import ElementTree
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

from ..runtime import artifact_check
from ..runtime.artifact_check import (
    MAX_FILE,
    _inspect_content,
    _limits,
    _office_container,
    inspect_artifact,
)


class ArtifactQualityTests(unittest.TestCase):
    def assert_passed(self, filename, content, check):
        result = inspect_artifact(filename, content)
        self.assertEqual(result["status"], "passed", result)
        self.assertEqual(result["sha256"], hashlib.sha256(content).hexdigest())
        self.assertIn(check, result["checks"])
        return result

    def test_real_office_and_pdf_parsers(self):
        import pymupdf
        from docx import Document
        from openpyxl import Workbook
        from pptx import Presentation

        document = Document()
        document.add_paragraph("中文报告，交付数量 12。")
        data = BytesIO()
        document.save(data)
        self.assert_passed("report.docx", data.getvalue(), "document_parse")
        workbook = Workbook()
        workbook.active.append(["数量", 12])
        workbook.active.append(["总计", "=B1*2"])
        data = BytesIO()
        workbook.save(data)
        result = self.assert_passed("data.xlsx", data.getvalue(), "workbook_parse")
        self.assertEqual(result["details"]["sheets"][0]["rows"], 2)
        self.assertEqual(result["details"]["formulas"], 1)
        deck = Presentation()
        deck.slides.add_slide(deck.slide_layouts[6])
        data = BytesIO()
        deck.save(data)
        self.assert_passed("deck.pptx", data.getvalue(), "presentation_parse")
        with pymupdf.open() as pdf:
            pdf.new_page().insert_text((40, 40), "Delivery 12")
            self.assert_passed("report.pdf", pdf.tobytes(), "pdf_parse")

    def test_pdf_requires_visible_chinese_even_when_text_extracts(self):
        import pymupdf

        with pymupdf.open() as document:
            page = document.new_page()
            page.insert_font(fontname="CN", fontbuffer=pymupdf.Font("cjk").buffer)
            page.insert_text((36, 65), "年度电商销售分析报告", fontname="CN", fontsize=16)
            page.insert_text((36, 120), "Sales 2024")
            document.subset_fonts()
            visible = document.tobytes(garbage=4, deflate=True)
            # Reproduce a readable text layer with no painted Chinese glyphs.
            page.draw_rect((30, 35, 270, 80), color=None, fill=(1, 1, 1))
            invisible = document.tobytes(garbage=4, deflate=True)
        with pymupdf.open(stream=invisible, filetype="pdf") as saved:
            self.assertIn("年度电商", saved[0].get_text())
        failed = inspect_artifact("blank.pdf", invisible)
        self.assertEqual(failed["status"], "failed", failed)
        self.assertIn("CJK", failed["error"])
        passed = self.assert_passed("report.pdf", visible, "pdf_cjk_render")
        self.assertEqual(passed["details"]["cjk_pages_checked"], 1)

    def test_pdf_rejects_simulated_bold_that_obscures_the_title(self):
        import pymupdf

        for width, expected in ((0.01, "passed"), (0.38, "failed"), (1.088, "failed")):
            with self.subTest(width=width), pymupdf.open() as pdf:
                page = pdf.new_page()
                page.insert_font(fontname="CN", fontbuffer=pymupdf.Font("cjk").buffer)
                page.insert_text((32, 120), "商品库存分析报告", fontname="CN", fontsize=32,
                                 render_mode=2, border_width=width)
                page.insert_text((32, 180), "各仓库库存数据如下" * 3, fontname="CN")
                pdf.subset_fonts()
                result = inspect_artifact("report.pdf", pdf.tobytes(garbage=4, deflate=True))
                self.assertEqual(result["status"], expected, result)
                if expected == "failed":
                    self.assertIn("render_mode=0", result["error"])

    def test_xlsx_distinguishes_stored_values_and_uncached_formulas(self):
        from openpyxl import Workbook, load_workbook

        for cached_value in (None, 0, 24):
            with self.subTest(cached_value=cached_value):
                workbook = Workbook()
                workbook.active.append(["Quantity", "Amount"])
                formula = "=A2-A2" if cached_value == 0 else "=A2*2"
                workbook.active.append([12, formula])
                data = BytesIO()
                workbook.save(data)
                if cached_value is not None:
                    rewritten = BytesIO()
                    with ZipFile(data) as source, ZipFile(rewritten, "w") as target:
                        for item in source.infolist():
                            content = source.read(item)
                            if item.filename == "xl/worksheets/sheet1.xml":
                                xml = ElementTree.fromstring(content)
                                namespace = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
                                xml.find(f".//{namespace}c[@r='B2']/{namespace}v").text = str(cached_value)
                                content = ElementTree.tostring(xml)
                            target.writestr(item, content)
                    data = rewritten
                result = self.assert_passed("formula.xlsx", data.getvalue(), "workbook_parse")
                self.assertEqual(result["details"]["formulas"], 1)
                self.assertEqual(result["details"]["uncached_formulas"], int(cached_value is None))
                self.assertEqual(
                    any("no cached result" in warning for warning in result["warnings"]),
                    cached_value is None,
                )
                saved = load_workbook(BytesIO(data.getvalue()), read_only=True)
                self.assertEqual(saved.active["B2"].value, formula)
                saved.close()
        workbook = Workbook()
        workbook.active.append([12, 24])
        data = BytesIO()
        workbook.save(data)
        result = self.assert_passed("values.xlsx", data.getvalue(), "workbook_parse")
        self.assertEqual(result["details"]["formulas"], 0)
        self.assertEqual(result["details"]["uncached_formulas"], 0)
        self.assertFalse(result["warnings"])

    def test_valid_headers_are_insufficient(self):
        for kind, member in (("docx", "word/document.xml"), ("xlsx", "xl/workbook.xml"), ("pptx", "ppt/presentation.xml")):
            data = BytesIO()
            with ZipFile(data, "w") as archive:
                archive.writestr("[Content_Types].xml", "<broken/>")
                archive.writestr(member, "<broken/>")
            self.assertEqual(inspect_artifact("broken." + kind, data.getvalue())["status"], "failed")
        self.assertEqual(inspect_artifact("broken.pdf", b"%PDF-1.7\ninvalid")["status"], "failed")

    def test_zip_bomb_is_rejected_before_document_parse(self):
        data = BytesIO()
        with ZipFile(data, "w", compression=ZIP_DEFLATED) as archive:
            archive.writestr("[Content_Types].xml", "<Types/>")
            archive.writestr("word/document.xml", b"x" * (33 * 1024 * 1024))
        report = inspect_artifact("oversized.docx", data.getvalue())
        self.assertEqual(report["status"], "failed")
        self.assertIn("inspection limits", report["error"])

    def test_text_structure_and_format_specific_failures(self):
        self.assert_passed("data.csv", "名称,数量\n产品,12\n".encode(), "text_parse")
        self.assert_passed("data.json", b'{"count":12}', "text_parse")
        for filename, content in (("data.json", b'{"count":NaN}'), ("data.csv", b'"unfinished'), ("data.xml", b'<!DOCTYPE x [<!ENTITY e "a">]><x>&e;</x>'), ("data.txt", b"\xff")):
            self.assertEqual(inspect_artifact(filename, content)["status"], "failed")

    def test_office_container_validation_edges(self):
        with self.assertRaisesRegex(ValueError, "readable Office"):
            _office_container(b"not a zip", "docx")

        missing = BytesIO()
        with ZipFile(missing, "w") as archive:
            archive.writestr("[Content_Types].xml", "<Types/>")
        with self.assertRaisesRegex(ValueError, "structure is invalid"):
            _office_container(missing.getvalue(), "docx")

        import warnings

        duplicate = BytesIO()
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)
            with ZipFile(duplicate, "w") as archive:
                archive.writestr("[Content_Types].xml", "<Types/>")
                archive.writestr("word/document.xml", "<doc/>")
                archive.writestr("word/document.xml", "<doc2/>")
        with self.assertRaisesRegex(ValueError, "structure is invalid"):
            _office_container(duplicate.getvalue(), "docx")

        corrupt = BytesIO()
        with ZipFile(corrupt, "w", compression=ZIP_STORED) as archive:
            archive.writestr("[Content_Types].xml", "<Types/>")
            archive.writestr("word/document.xml", b"<doc>payload123</doc>")
        mutated = corrupt.getvalue().replace(b"payload123", b"payload124", 1)
        with self.assertRaisesRegex(ValueError, "corrupt ZIP"):
            _office_container(mutated, "docx")

        fake_zip = MagicMock()
        fake_zip.__enter__.return_value = fake_zip
        fake_zip.infolist.return_value = [
            SimpleNamespace(filename="[Content_Types].xml", file_size=10, flag_bits=1)
        ]
        with (
            patch.object(artifact_check, "ZipFile", return_value=fake_zip),
            self.assertRaisesRegex(ValueError, "encrypted"),
        ):
            _office_container(b"PK", "docx")

        fake_zip.infolist.return_value = [
            SimpleNamespace(filename=f"f{i}", file_size=0, flag_bits=0)
            for i in range(4097)
        ]
        with (
            patch.object(artifact_check, "ZipFile", return_value=fake_zip),
            self.assertRaisesRegex(ValueError, "inspection limits"),
        ):
            _office_container(b"PK", "docx")

    def test_inspect_content_in_process_formats_and_edges(self):
        import openpyxl
        import pymupdf
        from docx import Document
        from openpyxl import Workbook
        from pptx import Presentation
        from pptx.util import Inches

        for bad_bytes in (b"", b"x" * (MAX_FILE + 1)):
            with self.assertRaisesRegex(ValueError, "between 1 byte and 5 MiB"):
                _inspect_content("a.txt", bad_bytes)

        # Empty docx warns; populated docx passes cleanly
        empty_doc = BytesIO()
        Document().save(empty_doc)
        report = _inspect_content("empty.docx", empty_doc.getvalue())
        self.assertIn("no paragraph text or tables", report["warnings"][0])

        full_doc = BytesIO()
        doc = Document()
        doc.add_paragraph("Hello")
        doc.save(full_doc)
        report = _inspect_content("full.docx", full_doc.getvalue())
        self.assertEqual(report["warnings"], [])
        self.assertIn("document_parse", report["checks"])

        # XLSX formulas and uncached formulas
        wb = Workbook()
        wb.active.append(["A", 2])
        wb.active.append(["B", "=B1*3"])
        xlsx_buf = BytesIO()
        wb.save(xlsx_buf)
        report = _inspect_content("calc.xlsx", xlsx_buf.getvalue())
        self.assertEqual(report["details"]["formulas"], 1)
        self.assertEqual(report["details"]["uncached_formulas"], 1)
        self.assertEqual(len(report["warnings"]), 2)

        # XLSX structural limits via lightweight fake workbooks
        class FakeSheet:
            def __init__(self, title, rows):
                self.title = title
                self._rows = rows

            def reset_dimensions(self):
                pass

            def iter_rows(self):
                return iter(self._rows)

        class FakeWorkbook:
            def __init__(self, sheets):
                self._sheets = sheets

            def __iter__(self):
                return iter(self._sheets)

            def __getitem__(self, title):
                return next(s for s in self._sheets if s.title == title)

            def close(self):
                pass

        dummy_cell = SimpleNamespace(data_type="n", value=1)
        limit_cases = (
            ([FakeSheet("S1", [() for _ in range(100001)])], "100000 row"),
            ([FakeSheet("S1", [[dummy_cell] * 16385])], "column inspection"),
            (
                [FakeSheet("S1", [[dummy_cell] * 1000 for _ in range(1001)])],
                "1000000 cell",
            ),
            ([FakeSheet(f"S{i}", []) for i in range(129)], "128 sheet"),
        )
        for sheets, message in limit_cases:
            with (
                self.subTest(message=message),
                patch.object(artifact_check, "_office_container"),
                patch.object(
                    openpyxl,
                    "load_workbook",
                    side_effect=[FakeWorkbook(sheets), FakeWorkbook(sheets)],
                ),
                self.assertRaisesRegex(ValueError, message),
            ):
                _inspect_content("big.xlsx", b"PK")

        # PPTX: 0 slides rejected; text frame parsed; out-of-bounds shape warns
        empty_deck = BytesIO()
        Presentation().save(empty_deck)
        with self.assertRaisesRegex(ValueError, "between 1 and 500 slides"):
            _inspect_content("empty.pptx", empty_deck.getvalue())

        deck_buf = BytesIO()
        deck = Presentation()
        slide = deck.slides.add_slide(deck.slide_layouts[6])
        box = slide.shapes.add_textbox(Inches(-1), Inches(1), Inches(2), Inches(1))
        box.text_frame.text = "Overflow title"
        deck.save(deck_buf)
        report = _inspect_content("deck.pptx", deck_buf.getvalue())
        self.assertEqual(report["details"]["shapes_outside_slide"], 1)
        self.assertTrue(any("outside the slide" in w for w in report["warnings"]))

        # PDF: Latin only, <4 Han chars, >96 Han chars + small/rotated spans, blank CJK, thick stroke, encrypted, repaired
        with pymupdf.open() as pdf:
            pdf.new_page().insert_text((40, 40), "Plain ASCII")
            report = _inspect_content("plain.pdf", pdf.tobytes())
            self.assertNotIn("pdf_cjk_render", report["checks"])

        with pymupdf.open() as pdf:
            page = pdf.new_page()
            page.insert_font(fontname="CN", fontbuffer=pymupdf.Font("cjk").buffer)
            page.insert_text((40, 60), "中文字", fontname="CN", fontsize=14)
            pdf.subset_fonts()
            report = _inspect_content("few_cjk.pdf", pdf.tobytes(garbage=4, deflate=True))
            self.assertIn("pdf_cjk_render", report["checks"])
            page.draw_rect((30, 35, 110, 80), color=None, fill=(1, 1, 1))
            with self.assertRaisesRegex(ValueError, "render blank"):
                _inspect_content("few_hidden.pdf", pdf.tobytes(garbage=4, deflate=True))

        with pymupdf.open() as pdf:
            page = pdf.new_page()
            page.insert_font(fontname="CN", fontbuffer=pymupdf.Font("cjk").buffer)
            # Tiny font (< 7px scaled) and rotated text trigger the span filter branch
            page.insert_text((30, 30), "极小字体测试", fontname="CN", fontsize=2)
            page.insert_text((30, 200), "旋转文本测试", fontname="CN", fontsize=14, rotate=90)
            # > 96 Han chars across two lines hit both box-cap branches
            for row in range(3):
                page.insert_text(
                    (36, 70 + row * 28),
                    "年度电商销售分析报告数据统计汇总说明" * 3,
                    fontname="CN",
                    fontsize=12,
                )
            pdf.subset_fonts()
            report = _inspect_content("many_cjk.pdf", pdf.tobytes(garbage=4, deflate=True))
            self.assertEqual(report["details"]["cjk_pages_checked"], 1)
            self.assertIn("pdf_cjk_render", report["checks"])

        with pymupdf.open() as pdf:
            page = pdf.new_page()
            page.insert_font(fontname="CN", fontbuffer=pymupdf.Font("cjk").buffer)
            page.insert_text((36, 65), "年度电商销售分析报告", fontname="CN", fontsize=16)
            pdf.subset_fonts()
            page.draw_rect((30, 35, 270, 80), color=None, fill=(1, 1, 1))
            with self.assertRaisesRegex(ValueError, "render blank"):
                _inspect_content("blank.pdf", pdf.tobytes(garbage=4, deflate=True))

        with pymupdf.open() as pdf:
            page = pdf.new_page()
            page.insert_font(fontname="CN", fontbuffer=pymupdf.Font("cjk").buffer)
            page.insert_text(
                (32, 120), "商品库存分析报告", fontname="CN", fontsize=32,
                render_mode=2, border_width=0.4,
            )
            pdf.subset_fonts()
            with self.assertRaisesRegex(ValueError, "thick CJK text strokes"):
                _inspect_content("thick.pdf", pdf.tobytes(garbage=4, deflate=True))

        with pymupdf.open() as pdf:
            pdf.new_page().insert_text((40, 40), "secret")
            encrypted = pdf.tobytes(
                encryption=pymupdf.PDF_ENCRYPT_AES_256,
                user_pw="secret",
                owner_pw="owner",
            )
        with self.assertRaisesRegex(ValueError, "unencrypted"):
            _inspect_content("secret.pdf", encrypted)

        fake_pdf = MagicMock(needs_pass=False, page_count=1, is_repaired=True)
        fake_pdf.__enter__.return_value = fake_pdf
        with (
            patch.object(pymupdf, "open", return_value=fake_pdf),
            self.assertRaisesRegex(ValueError, "structural repair"),
        ):
            _inspect_content("repaired.pdf", b"%PDF-1.7")

        # Text / JSON / CSV / XML / extensionless files
        self.assertEqual(_inspect_content("a.json", b'{"ok":1}')["format"], "json")
        with self.assertRaisesRegex(ValueError, "non-finite"):
            _inspect_content("a.json", b'{"x":Infinity}')
        self.assertEqual(_inspect_content("a.csv", b"a,b\n1,2\n")["details"]["rows"], 2)
        self.assertEqual(_inspect_content("a.xml", b"<root/>")["format"], "xml")
        with self.assertRaisesRegex(ValueError, "entities"):
            _inspect_content("a.xml", b'<!ENTITY x "y"><root/>')
        readme = _inspect_content("README", b"hello")
        self.assertEqual(readme["format"], "file")
        self.assertEqual(readme["checks"], ["size", "sha256"])

    def test_limits_and_inspect_artifact_protocol_failures(self):
        with (
            patch.object(artifact_check.resource, "setrlimit") as setrlimit,
            patch.object(artifact_check.sys, "platform", "linux"),
            patch.object(artifact_check.os, "geteuid", return_value=0),
            patch.object(artifact_check.os, "setgroups") as setgroups,
            patch.object(artifact_check.os, "setgid") as setgid,
            patch.object(artifact_check.os, "setuid") as setuid,
        ):
            _limits()
            setrlimit.assert_any_call(
                artifact_check.resource.RLIMIT_AS, (512 * 1024 * 1024,) * 2
            )
            setgroups.assert_called_once_with([])
            setgid.assert_called_once_with(65532)
            setuid.assert_called_once_with(65532)

        with (
            patch.object(artifact_check.resource, "setrlimit") as setrlimit,
            patch.object(artifact_check.sys, "platform", "darwin"),
            patch.object(artifact_check.os, "geteuid", return_value=1000),
            patch.object(artifact_check.os, "setuid") as setuid,
        ):
            _limits()
            self.assertNotIn(
                artifact_check.resource.RLIMIT_AS,
                {c.args[0] for c in setrlimit.call_args_list},
            )
            setuid.assert_not_called()

        # Timeout path in inspect_artifact
        def popen_timeout(*_args, **_kwargs):
            proc = MagicMock(pid=99999, returncode=0)
            proc.communicate.side_effect = subprocess.TimeoutExpired("python", 1)
            return proc

        with (
            patch.object(artifact_check.subprocess, "Popen", side_effect=popen_timeout),
            patch.object(artifact_check.os, "killpg", side_effect=ProcessLookupError),
        ):
            result = inspect_artifact("a.txt", b"hello", timeout_seconds=1)
            self.assertEqual(result["status"], "failed")

        # Non-zero exit, invalid JSON, bad status, mismatched sha256
        for returncode, stdout_bytes in (
            (1, b"{}"),
            (0, b"not-json"),
            (0, json.dumps({"status": "unknown"}).encode()),
            (0, json.dumps({"status": "passed", "sha256": "0" * 64}).encode()),
        ):
            with self.subTest(returncode=returncode, stdout_bytes=stdout_bytes):
                def make_popen(*_args, stdout=None, **_kwargs):
                    proc = MagicMock(pid=99998, returncode=returncode)
                    def fake_comm(_payload, timeout=None):
                        stdout.write(stdout_bytes)
                        stdout.flush()
                    proc.communicate.side_effect = fake_comm
                    return proc

                with (
                    patch.object(artifact_check.subprocess, "Popen", side_effect=make_popen),
                    patch.object(artifact_check.os, "killpg", side_effect=ProcessLookupError),
                ):
                    result = inspect_artifact("a.txt", b"hello")
                    self.assertEqual(result["status"], "failed")


if __name__ == "__main__":
    unittest.main()
