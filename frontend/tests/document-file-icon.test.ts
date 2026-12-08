import { FileSpreadsheetIcon, FileImageIcon, FileCodeIcon, FileBadgeIcon, PresentationIcon, FileTextIcon, FileQuestionMarkIcon, FileTypeIcon, FileArchiveIcon } from "lucide-react"
import { expect, test } from "bun:test"

import {
  getDocumentFileIcon,
  getDocumentFileIconColor,
} from "../src/components/knowledge/document-file-icon"

test("selects a file icon from the document extension", () => {
  expect(getDocumentFileIcon("notice.PDF")).toBe(FileBadgeIcon)
  expect(getDocumentFileIcon("report.docx")).toBe(FileTypeIcon)
  expect(getDocumentFileIcon("slides.pptx")).toBe(PresentationIcon)
  expect(getDocumentFileIcon("data.xlsx")).toBe(FileSpreadsheetIcon)
  expect(getDocumentFileIcon("payload.json")).toBe(FileTextIcon)
  expect(getDocumentFileIcon("notes.md")).toBe(FileCodeIcon)
  expect(getDocumentFileIcon("photo.webp")).toBe(FileImageIcon)
  expect(getDocumentFileIcon("archive.zip")).toBe(FileArchiveIcon)
  expect(getDocumentFileIcon("unknown.bin")).toBe(FileQuestionMarkIcon)
  expect(getDocumentFileIconColor("notice.PDF")).toContain("text-red-600")
  expect(getDocumentFileIconColor("report.docx")).toContain("text-blue-600")
  expect(getDocumentFileIconColor("data.xlsx")).toContain("text-emerald-600")
  expect(getDocumentFileIconColor("slides.pptx")).toContain("text-orange-600")
  expect(getDocumentFileIconColor("unknown.bin")).toBe("!text-muted-foreground")
})
