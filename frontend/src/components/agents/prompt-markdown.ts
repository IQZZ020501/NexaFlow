// Read only the formatting emitted by the draft renderer. Never send browser HTML.
export function readPromptMarkdown(editor: HTMLElement) {
  if (!editor.textContent?.trim() && !editor.querySelector("hr")) return ""
  return children(editor).replaceAll("\u00a0", " ")
}

function children(parent: Element): string {
  let result = ""
  for (const node of parent.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      result += node.textContent
      continue
    }
    if (!(node instanceof HTMLElement)) continue
    if (
      result &&
      !result.endsWith("\n") &&
      node.matches(
        "p, div, h1, h2, h3, h4, h5, h6, blockquote, pre, ul, ol, hr"
      )
    ) {
      result += node.matches("div, ul, ol") ? "\n" : "\n\n"
    }
    result += markdown(node)
  }
  return result
}

function markdown(element: HTMLElement): string {
  const tag = element.tagName
  if (tag === "BR") return "\n"
  if (tag === "HR") return "---"
  if (tag === "PRE") {
    const code = element.querySelector("code")
    const language = code?.className.match(/language-([^\s]+)/)?.[1] ?? ""
    const text = element.textContent?.replace(/\n$/, "") ?? ""
    const fence = text.includes("```") ? "~~~" : "```"
    return `${fence}${language}\n${text}\n${fence}`
  }
  if (tag === "UL" || tag === "OL") {
    const start = Number(element.getAttribute("start") ?? 1)
    return Array.from(element.children, (item, index) => {
      const marker = tag === "UL" ? "- " : `${start + index}. `
      return (
        marker +
        children(item).replaceAll("\n", "\n" + " ".repeat(marker.length))
      )
    }).join("\n")
  }
  if (tag === "TABLE") {
    const rows = Array.from(element.querySelectorAll("tr"), (row) =>
      Array.from(row.cells, (cell) => children(cell).replaceAll("|", "\\|"))
    )
    if (!rows.length) return ""
    rows.splice(
      1,
      0,
      rows[0].map(() => "---")
    )
    return rows.map((row) => "| " + row.join(" | ") + " |").join("\n")
  }
  if (tag === "INPUT")
    return (element as HTMLInputElement).checked ? "[x]" : "[ ]"
  const text = children(element)
  if (element.dataset.image) return element.dataset.image
  if (element.dataset.link) return `[${text}](${element.dataset.link})`
  if (!text) return ""
  if (tag === "STRONG") return "**" + text + "**"
  if (tag === "EM") return "*" + text + "*"
  if (tag === "DEL") return "~~" + text + "~~"
  if (tag === "CODE") return "`" + text + "`"
  if (tag === "BLOCKQUOTE") return text.replace(/^/gm, "> ")
  if (/^H[1-6]$/.test(tag)) return "#".repeat(Number(tag[1])) + " " + text
  return text
}
