import type { LanguageRegistration } from "shiki/core"
import type { Viewer } from "../preview-protocol"

// Match the chat code block limit. Larger files still show the full source.
const MAX_RICH_CHARS = 50_000
const grammars: Record<
  string,
  () => Promise<{ default: LanguageRegistration[] }>
> = {
  py: () => import("@shikijs/langs/python"),
  js: () => import("@shikijs/langs/javascript"),
  ts: () => import("@shikijs/langs/typescript"),
  java: () => import("@shikijs/langs/java"),
  go: () => import("@shikijs/langs/go"),
  rs: () => import("@shikijs/langs/rust"),
  cpp: () => import("@shikijs/langs/cpp"),
  c: () => import("@shikijs/langs/c"),
  h: () => import("@shikijs/langs/c"),
  cs: () => import("@shikijs/langs/csharp"),
  rb: () => import("@shikijs/langs/ruby"),
  php: () => import("@shikijs/langs/php"),
  swift: () => import("@shikijs/langs/swift"),
  kt: () => import("@shikijs/langs/kotlin"),
  jsx: () => import("@shikijs/langs/jsx"),
  tsx: () => import("@shikijs/langs/tsx"),
  vue: () => import("@shikijs/langs/vue"),
  css: () => import("@shikijs/langs/css"),
  yaml: () => import("@shikijs/langs/yaml"),
  toml: () => import("@shikijs/langs/toml"),
  ini: () => import("@shikijs/langs/ini"),
  xml: () => import("@shikijs/langs/xml"),
  sql: () => import("@shikijs/langs/sql"),
  sh: () => import("@shikijs/langs/shellscript"),
  ps1: () => import("@shikijs/langs/powershell"),
  bat: () => import("@shikijs/langs/bat"),
}

function coloredText(value: string, color?: string) {
  const span = document.createElement("span")
  span.textContent = value
  if (color) span.style.color = color
  return span
}

async function codeLines(source: string, format: string) {
  if (source.split(/\r\n?|\n/).length > 5000)
    throw new Error("Too many code lines")
  const [
    { createHighlighterCore },
    { createJavaScriptRegexEngine },
    theme,
    grammar,
  ] = await Promise.all([
    import("shiki/core"),
    import("shiki/engine/javascript"),
    import("@shikijs/themes/github-light"),
    grammars[format](),
  ])
  const highlighter = await createHighlighterCore({
    engine: createJavaScriptRegexEngine({ forgiving: true }),
    langs: [grammar.default],
    themes: [theme.default],
  })
  try {
    const { tokens } = highlighter.codeToTokens(source, {
      lang: grammar.default.at(-1)!.name,
      theme: "github-light",
      tokenizeMaxLineLength: 1500,
      tokenizeTimeLimit: 25,
    })
    const lines = document.createElement("ol")
    lines.style.cssText =
      "margin:0;padding-left:5em;color:#71717a;white-space:pre"
    for (const line of tokens) {
      const item = document.createElement("li")
      item.style.minHeight = "1.6em"
      for (const token of line)
        item.append(coloredText(token.content, token.color))
      lines.append(item)
    }
    return lines
  } finally {
    highlighter.dispose()
  }
}

function jsonTree(source: string, lines: boolean) {
  const records = lines
    ? source.split(/\r?\n/).filter((line) => line.trim())
    : [source]
  for (const record of records) JSON.parse(record)
  // Format the original tokens to preserve large IDs, duplicate keys and escapes.
  const tokens =
    source.match(/"(?:\\.|[^"\\])*"|[{}[\],:]|[^\s{}[\],:"]+/g) ?? []
  if (tokens.length > 12_000) throw new Error("Excessive JSON tokens")
  const tree = document.createElement("div")
  let index = 0
  function appendValue(parent: HTMLElement, depth: number) {
    if (depth > 64) throw new Error("JSON nesting too deep")
    const key = tokens[index + 1] === ":" ? tokens[index] : null
    if (key) index += 2
    const value = tokens[index++]
    const group = value === "[" || value === "{"
    const row = document.createElement(group ? "summary" : "div")
    if (key) row.append(coloredText(key, "#005cc5"), ": ")
    if (group) {
      const end = value === "[" ? "]" : "}"
      const details = document.createElement("details")
      details.open = true
      row.style.cursor = "pointer"
      row.append(value)
      const nested = document.createElement("div")
      nested.style.paddingLeft = "1.5em"
      while (tokens[index] !== end) appendValue(nested, depth + 1)
      index++
      details.append(row, nested, end)
      parent.append(details)
    } else {
      row.append(
        coloredText(value, value.startsWith('"') ? "#032f62" : "#d73a49")
      )
      parent.append(row)
    }
    if (tokens[index] === ",") {
      index++
      parent.lastElementChild!.append(",")
    }
  }
  while (index < tokens.length) appendValue(tree, 0)
  return tree
}

export async function openText(
  container: HTMLElement,
  bytes: ArrayBuffer,
  format: string
): Promise<Viewer> {
  const code = Object.hasOwn(grammars, format)
  if (!code && !["txt", "log", "json", "jsonl"].includes(format))
    throw new Error("Unsupported text format")
  const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  const content = document.createElement("div")
  content.style.cssText =
    "font:13px/1.6 ui-monospace,monospace;white-space:pre-wrap;overflow-wrap:anywhere;tab-size:4"
  try {
    if (
      source.length <= MAX_RICH_CHARS &&
      (format === "json" || format === "jsonl")
    )
      content.append(jsonTree(source, format === "jsonl"))
    else if (source.length <= MAX_RICH_CHARS && code)
      content.append(await codeLines(source, format))
    else content.textContent = source
  } catch {
    content.textContent = source
  }
  container.style.background = "white"
  container.append(content)
  return {
    metadata: { pageCount: 0, sheets: [], truncated: false },
    render({ zoom }) {
      content.style.zoom = String(zoom)
    },
    destroy() {
      content.remove()
      container.style.removeProperty("background")
    },
  }
}
