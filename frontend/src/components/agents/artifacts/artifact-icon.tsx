import Image from "next/image"

import type { PreviewFormat } from "@/lib/agent-artifacts"
import { cn } from "@/lib/utils"

const ARTIFACT_ICONS: Partial<Record<PreviewFormat, string>> = {
  docx: "word",
  xlsx: "excel",
  pptx: "powerpoint",
  html: "html",
  md: "markdown",
  txt: "text",
  log: "log",
  csv: "table",
  tsv: "table",
  json: "json",
  jsonl: "json",
  mmd: "diagram",
  zip: "archive",
  png: "image",
  jpg: "image",
  gif: "image",
  webp: "image",
  svg: "vector",
  yaml: "config",
  toml: "config",
  ini: "config",
  xml: "config",
  sql: "database",
  sh: "terminal",
  ps1: "terminal",
  bat: "terminal",
}

export function ArtifactIcon({
  format,
  className,
}: {
  format: PreviewFormat
  className?: string
}) {
  const src =
    format === "pdf"
      ? "/skill-icons/pdf.png"
      : `/artifact-icons/${ARTIFACT_ICONS[format] ?? "code"}.svg`
  return (
    <Image
      src={src}
      alt=""
      aria-hidden="true"
      width={32}
      height={32}
      unoptimized
      className={cn("size-5 shrink-0 object-contain", className)}
    />
  )
}
