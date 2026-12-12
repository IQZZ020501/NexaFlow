import { markdownFence } from "@/lib/agent-markdown"

export type ArtifactEvent = {
  tool_name?: string
  status?: string
  output?: unknown
}

export type PreviewFormat = "html" | "pdf" | "docx" | "xlsx" | "pptx"

export type PreviewArtifact = {
  artifactId?: string
  relativePath?: string
  filename: string
  downloadUrl: string
  format: PreviewFormat
}

export const MAX_PREVIEW_BYTES = 5 * 1024 * 1024

export const PREVIEW_MIME_TYPES: Record<PreviewFormat, string> = {
  html: "text/html",
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
}

const ARTIFACT_PATH = /^\/api\/v1\/artifacts\/[A-Za-z0-9._~-]+$/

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

/** Only successful, platform-generated files can become previews. */
export function previewArtifactsForEvents(events: readonly ArtifactEvent[]) {
  const artifacts = new Map<string, PreviewArtifact>()
  for (const event of events) {
    if (
      event.status !== "succeeded" ||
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
        !/\.(html?|pdf|docx|xlsx|pptx)$/i.test(filename) ||
        typeof downloadUrl !== "string" ||
        !ARTIFACT_PATH.test(downloadUrl)
      ) {
        continue
      }
      const relativePath =
        typeof file.relative_path === "string" ? file.relative_path : filename
      const extension = filename.split(".").pop()!.toLowerCase()
      artifacts.set(relativePath, {
        ...(typeof file.artifact_id === "string"
          ? { artifactId: file.artifact_id }
          : {}),
        ...(typeof file.relative_path === "string" ? { relativePath } : {}),
        filename,
        downloadUrl: artifactContentUrl(file) ?? downloadUrl,
        format: extension === "htm" ? "html" : (extension as PreviewFormat),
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
  /^#{1,6}[ \t]+(?:下载|下載|downloads?)[ \t]*[：:]?[ \t]*$/i

/** The card owns the download action. Keep surrounding prose, code and non-card links. */
export function separateArtifactDownloads(
  content: string,
  events: readonly ArtifactEvent[]
) {
  const captions = new Map<string, string>()
  const cards = new Set(
    previewArtifactsForEvents(events).map((file) => file.downloadUrl)
  )
  if (!cards.size) return { body: content, captions }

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
  return { body: lines.join("\n").trim(), captions }
}
