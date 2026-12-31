import { markdownFence } from "@/lib/agent-markdown"

export type ArtifactEvent = {
  tool_name?: string
  status?: string
  output?: unknown
}

export type PreviewFormat = keyof typeof PREVIEW_MIME_TYPES

export type PreviewArtifact = {
  artifactId?: string
  skillPackage?: boolean
  relativePath?: string
  filename: string
  downloadUrl: string
  format: PreviewFormat
}

export const MAX_PREVIEW_BYTES = 5 * 1024 * 1024

export const PREVIEW_MIME_TYPES = {
  html: "text/html",
  md: "text/markdown",
  txt: "text/plain",
  log: "text/plain",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  json: "application/json",
  jsonl: "application/x-ndjson",
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  svg: "image/svg+xml",
  mmd: "text/plain",
  zip: "application/zip",
  py: "text/x-python",
  java: "text/x-java-source",
  js: "text/plain",
  ts: "text/plain",
  go: "text/plain",
  rs: "text/plain",
  cpp: "text/plain",
  c: "text/plain",
  h: "text/plain",
  cs: "text/plain",
  rb: "text/plain",
  php: "text/plain",
  swift: "text/plain",
  kt: "text/plain",
  jsx: "text/plain",
  tsx: "text/plain",
  vue: "text/plain",
  css: "text/plain",
  yaml: "text/plain",
  toml: "text/plain",
  ini: "text/plain",
  xml: "application/xml",
  sql: "text/plain",
  sh: "text/plain",
  ps1: "text/plain",
  bat: "text/plain",
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
}

export function artifactPreviewFormat(extension: string): PreviewFormat | null {
  const format = extension.toLowerCase()
  if (format === "htm") return "html"
  if (format === "markdown") return "md"
  if (format === "jpeg") return "jpg"
  if (format === "mermaid") return "mmd"
  if (format === "yml") return "yaml"
  return Object.hasOwn(PREVIEW_MIME_TYPES, format)
    ? (format as PreviewFormat)
    : null
}

export function isTextPreview(format: PreviewFormat) {
  return (
    PREVIEW_MIME_TYPES[format].startsWith("text/") ||
    ["json", "jsonl", "xml", "svg"].includes(format)
  )
}

// Older exports used OS-specific MIME guesses. Accept those only for the
// corresponding source format, with strict UTF-8 decoding before display.
const legacyTextTypes: Partial<Record<PreviewFormat, string[]>> = {
  js: ["text/javascript", "application/javascript"],
  ts: ["video/mp2t", "text/typescript", "application/typescript"],
  rs: ["application/rls-services+xml", "text/x-rust"],
  c: ["text/x-c", "text/x-csrc"],
  h: ["text/x-c", "text/x-chdr"],
  cpp: ["text/x-c", "text/x-c++src"],
  css: ["text/css"],
  sh: ["application/x-sh", "text/x-sh"],
  sql: ["application/sql", "application/x-sql"],
  bat: ["application/x-msdownload", "application/x-bat"],
  mmd: ["application/vnd.chipnuts.karaoke-mmd"],
  yaml: ["application/yaml", "application/x-yaml", "text/yaml"],
  toml: ["application/toml"],
  xml: ["text/xml"],
}

export function matchesPreviewType(
  format: PreviewFormat,
  filename: string,
  type: string
) {
  const mime = type.split(";")[0].trim().toLowerCase()
  if (mime === PREVIEW_MIME_TYPES[format]) return true
  if (mime === "application/octet-stream")
    return (
      (/\.markdown$/i.test(filename) && format === "md") ||
      (PREVIEW_MIME_TYPES[format] === "text/plain" && format !== "txt") ||
      format === "jsonl"
    )
  return legacyTextTypes[format]?.includes(mime) ?? false
}

const ARTIFACT_PATH = /^\/api\/v1\/artifacts\/[A-Za-z0-9._~-]+$/
const UUID_V4_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export function imageDownloadUrl(file: Record<string, unknown>, url: string) {
  const id = typeof file.artifact_id === "string" ? file.artifact_id.trim() : ""
  return UUID_V4_PATTERN.test(id) ? `/api/v1/artifacts/${id}` : url
}

function pixelSize(value: unknown) {
  if (typeof value === "string" && /^[1-9]\d{0,9}x[1-9]\d{0,9}$/.test(value))
    return value.replace("x", "×")
}

// The image tool already displays a thumbnail and a download link in the answer.
// Register its PNG in the same switcher without creating a duplicate card.
export function inlineImagePreviews(events: readonly ArtifactEvent[]) {
  const images = new Map<
    string,
    PreviewArtifact & { actualSize?: string; requestedSize?: string }
  >()
  for (const { tool_name, status, output } of events) {
    if (
      tool_name !== "generate_image" ||
      status !== "succeeded" ||
      !output ||
      typeof output !== "object"
    )
      continue
    const file = output as Record<string, unknown>
    const { filename, download_url: url } = file
    if (
      typeof filename !== "string" ||
      !/\.png$/i.test(filename) ||
      typeof url !== "string" ||
      !ARTIFACT_PATH.test(url) ||
      file.preview_url !== `${url}/preview`
    )
      continue
    const downloadUrl = imageDownloadUrl(file, url)
    images.set(`${downloadUrl}/preview`, {
      filename,
      downloadUrl,
      format: "png",
      actualSize: pixelSize(file.actual_size),
      requestedSize: pixelSize(file.requested_size),
    })
  }
  return images
}

export function artifactContentUrl(file: Record<string, unknown>) {
  return typeof file.artifact_id === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      file.artifact_id
    )
    ? `/api/v1/artifacts/${file.artifact_id}/content`
    : null
}
const FILE_TOOLS = new Set([
  "create_artifact",
  "documents_skill",
  "pdf_skill",
  "spreadsheets_skill",
  "pptx_skill",
])

// A command can export valid files before a later step exits unsuccessfully.
export function commandOutput(event: ArtifactEvent) {
  const output = event.output
  if (
    (event.tool_name === "bash" || event.tool_name === "network_bash") &&
    output &&
    typeof output === "object" &&
    "exit_code" in output &&
    typeof output.exit_code === "number"
  )
    return {
      code: output.exit_code,
      timedOut: "timed_out" in output && output.timed_out === true,
    }
}

export function hasArtifactOutput(event: ArtifactEvent) {
  return (
    event.status === "succeeded" ||
    (event.status === "failed" && !!commandOutput(event))
  )
}

/** Only platform-generated files can become previews. */
export function previewArtifactsForEvents(events: readonly ArtifactEvent[]) {
  const artifacts = new Map<string, PreviewArtifact>()
  for (const event of events) {
    if (
      !hasArtifactOutput(event) ||
      !event.output ||
      typeof event.output !== "object"
    )
      continue
    const output = event.output as Record<string, unknown>
    const files = FILE_TOOLS.has(event.tool_name ?? "")
      ? [output]
      : (event.tool_name === "bash" ||
            event.tool_name === "network_bash" ||
            event.tool_name === "run_skill_script") &&
          Array.isArray(output.artifacts)
        ? output.artifacts
        : []
    for (const file of files) {
      if (!file || typeof file !== "object") continue
      const { filename, download_url: downloadUrl } = file
      if (
        typeof filename !== "string" ||
        !filename.includes(".") ||
        typeof downloadUrl !== "string" ||
        !ARTIFACT_PATH.test(downloadUrl)
      ) {
        continue
      }
      const format = artifactPreviewFormat(filename.split(".").pop()!)
      if (!format) continue
      const relativePath =
        typeof file.relative_path === "string" ? file.relative_path : filename
      const contentUrl = artifactContentUrl(file)
      artifacts.set(relativePath, {
        ...(typeof file.artifact_id === "string"
          ? { artifactId: file.artifact_id }
          : {}),
        ...(typeof file.relative_path === "string" ? { relativePath } : {}),
        filename,
        ...(contentUrl &&
        (event.tool_name === "bash" || event.tool_name === "network_bash") &&
        file.skill_package === true &&
        (format === "zip" || filename.toLowerCase() === "skill.md")
          ? { skillPackage: true }
          : {}),
        downloadUrl: contentUrl ?? downloadUrl,
        format,
      })
    }
  }
  const urls = new Set<string>()
  return [...artifacts.values()].filter(({ downloadUrl }) => {
    if (urls.has(downloadUrl)) return false
    urls.add(downloadUrl)
    return true
  })
}

/** The policy precedes all untrusted markup, including full HTML documents. */
export function htmlPreviewDocument(html: string) {
  const policy = [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    "img-src data: blob:",
    "font-src data:",
    "media-src data: blob:",
    "connect-src 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "worker-src 'none'",
    "base-uri about:",
    "form-action 'none'",
  ].join("; ")
  // Do not parse or mount this markup in the host document. The iframe must
  // keep sandbox="allow-scripts" without allow-same-origin on every surface.
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer"><base href="about:srcdoc"><meta name="viewport" content="width=device-width, initial-scale=1"></head>${html}</html>`
}

const FILE_REFERENCE =
  /(?<!!)\[((?:\\.|[^\]\\\n])+)\]\((\/api\/v1\/artifacts\/[A-Za-z0-9._~-]+(?:\/content)?)\)/g
const DOWNLOAD_PREFIX =
  /^\s*(?:[-*+] |[0-9]+[.)] )?(?:📄\s*)?(?:(?:下载(?:地址|链接)?|下載(?:地址|連結)?|download(?: link)?)\s*[：:]\s*)?$/i
const DOWNLOAD_HEADING =
  /^#{1,6}[ \t]+(?:下载|下載|交付(?:文件|檔案)|(?:重新)?生成的?(?:文件|檔案)|downloads?|deliverables?|files?)[ \t]*[：:]?[ \t]*$/i

/** The card owns the download action. Keep surrounding prose, code and non-card links. */
export function separateArtifactDownloads(
  content: string,
  events: readonly ArtifactEvent[]
) {
  const captions = new Map<string, string>()
  const cards = new Set(
    previewArtifactsForEvents(events).map((file) => file.downloadUrl)
  )
  if (!cards.size) return { body: content, captions, hasCards: false }

  const lines: string[] = []
  let fence = ""
  let section = -1
  let removedDownload = false
  function finishSection() {
    if (section >= 0 && removedDownload) lines.length = section
    section = -1
    removedDownload = false
  }
  for (const line of content.split("\n")) {
    const inCode = !!fence
    fence = markdownFence(line, fence)
    if (inCode || fence) {
      section = -1
      lines.push(line)
      continue
    }
    if (/^#{1,6} /.test(line)) {
      finishSection()
      if (DOWNLOAD_HEADING.test(line)) section = lines.length
      lines.push(line)
      continue
    }
    const match = line.matchAll(FILE_REFERENCE).next().value
    if (
      match &&
      cards.has(match[2]) &&
      DOWNLOAD_PREFIX.test(line.slice(0, match.index))
    ) {
      const suffix = line.slice(match.index + match[0].length).trim()
      if (!suffix || /^[—–-]\s*[^*[\x60<>]{1,128}$/.test(suffix)) {
        if (suffix) captions.set(match[2], suffix.slice(1).trim())
        removedDownload = true
        continue
      }
    }
    if (line.trim()) section = -1
    lines.push(
      line.replace(FILE_REFERENCE, (link, label, url) =>
        cards.has(url) ? label : link
      )
    )
  }
  finishSection()
  return { body: lines.join("\n").trim(), captions, hasCards: true }
}

// Fold only explicit check sections in file answers. Keep limitations, fenced
// examples and documents with cross-section Markdown references intact.
export function deliverySections(content: string, hasCards: boolean) {
  const sections: { title?: string; body: string }[] = []
  if (!hasCards || /^ {0,3}\[[^\n]+\]:/m.test(content))
    return [{ body: content, title: undefined }]
  const lines = content.split("\n")
  let fence = ""
  let start = 0
  let title: string | undefined
  for (const [index, line] of lines.entries()) {
    fence = markdownFence(line, fence)
    if (fence || !/^#{1,2} /.test(line)) continue
    const match =
      /^## +((?:重新读取后的|数据与)?校验结果|(?:重新讀取後的|資料與)?驗證結果|(?:validation|verification) results) *$/i.exec(
        line
      )
    if (!match && !title) continue
    const body = lines.slice(start, index).join("\n").trim()
    if (body || title) sections.push({ title, body })
    title = match?.[1]
    start = match ? index + 1 : index
  }
  const body = lines.slice(start).join("\n").trim()
  if (body || title) sections.push({ title, body })
  return sections
}
