// Historical answers can contain multiple Markdown blocks on a heading line.
// Only repair clear structural boundaries. Keep valid examples and code intact.
const HEADING = /^#{1,6}[ \t]+/
const PACKED_TABLE = /\|[ \t]*:?-{3,}:?[ \t]*\|/
const INLINE_FENCE = / \x60{3}([\w+-]*) (.+)$/
const SHORT_TITLE =
  /^(#{1,6} \p{Script=Han}{1,20}(?:（[^）]{1,48}）|「[^」]{1,48}」)?\p{Script=Han}{0,12}) (?=.{16})/u

export function markdownFence(line: string, current: string): string {
  const marker = line.match(/^ {0,3}(\x60{3,}|~{3,})/)?.[1]
  if (!marker) return current
  if (!current) return marker
  return marker.startsWith(current) && line.trim() === marker ? "" : current
}

function expandSection(section: string) {
  if (PACKED_TABLE.test(section) && section.includes("| |")) {
    const start = section.indexOf("|")
    return (
      section.slice(0, start).trimEnd() +
      "\n\n" +
      section.slice(start).replace(/\|[ \t]+(?=\|)/g, "|\n")
    )
  }
  const list = section.search(/ (?=[-+*] |1\. )/)
  if (list >= 0) {
    return (
      section.slice(0, list).replace(SHORT_TITLE, "$1\n\n") +
      "\n\n" +
      section.slice(list + 1).replace(/ (?=(?:[-+*]|\d{1,3}\.) )/g, "\n")
    )
  }
  return section.replace(SHORT_TITLE, "$1\n\n")
}

export function recoverAgentMarkdown(content: string) {
  if (!/^#{1,6} /m.test(content)) return content
  const hasBrokenFence = /^#{1,6} .+ \x60{3}[\w+-]* [^\x60\n]+$/m.test(content)
  let fence = ""
  return content
    .split("\n")
    .map((line) => {
      const inCode = !!fence
      fence = markdownFence(line, fence)
      if (inCode || fence || !HEADING.test(line)) return line
      const opener = line.match(INLINE_FENCE)
      if (opener && !opener[2].includes("\x60\x60\x60")) {
        fence = "\x60\x60\x60"
        return (
          expandSection(line.slice(0, opener.index)) +
          "\n\n" +
          fence +
          opener[1] +
          "\n" +
          opener[2]
        )
      }
      const ordered = line.includes(" 1. ") && line.includes(" 2. ")
      if (
        line.includes(" ##") &&
        (PACKED_TABLE.test(line) || ordered || / [-+*] /.test(line))
      ) {
        return line
          .split(/ (?=#{2,6} )/)
          .map(expandSection)
          .join("\n\n")
      }
      if (ordered || (hasBrokenFence && line.length > 100))
        return expandSection(line)
      return line
    })
    .join("\n")
}
