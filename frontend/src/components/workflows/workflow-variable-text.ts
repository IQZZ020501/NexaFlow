/**
 * Edit readable labels without serializing translated titles. Source ranges
 * keep distinct references even when several nodes share the same title.
 */
export function variableText(
  raw: string,
  describe: (source: string, field: string) => string | null
) {
  const spans: { start: number; end: number; offset: number }[] = []
  let offset = 0
  const text = raw.replace(
    /{{\s*([A-Za-z0-9_-]+)(?:\.([A-Za-z0-9_.-]+))?\s*}}/g,
    (reference, source: string, field: string | undefined, index: number) => {
      const label = describe(source, field ?? "")
      if (!label) return reference
      const display = `【${label}】`
      const start = index - offset
      offset += reference.length - display.length
      spans.push({ start, end: start + display.length, offset })
      return display
    }
  )

  function rawIndex(position: number) {
    let delta = 0
    for (const span of spans) {
      if (span.end > position) break
      delta = span.offset
    }
    return position + delta
  }

  function range(start: number, end: number) {
    // Insertions within a variable follow it. Selections touching part of
    // one include the whole variable, keeping localized labels out of data.
    for (const span of spans) {
      if (span.start < start && start < span.end) {
        start = start === end ? span.end : span.start
      }
      if (span.start < end && end < span.end) end = span.end
    }
    return { from: rawIndex(start), to: rawIndex(end), start }
  }

  function replace(start: number, end: number, inserted: string) {
    const selection = range(start, end)
    return {
      value: raw.slice(0, selection.from) + inserted + raw.slice(selection.to),
      caret: selection.start + inserted.length,
    }
  }

  function edit(next: string, caret?: number | null) {
    // The caret bounds both ends of the edit. Otherwise deleting the first
    // of two identical labels could inadvertently remove the second.
    let start = 0
    let end = text.length
    let nextEnd = next.length
    if (caret != null) {
      while (
        end > 0 &&
        nextEnd > caret &&
        text[end - 1] === next[nextEnd - 1]
      ) {
        end--
        nextEnd--
      }
    }
    while (start < end && start < nextEnd && text[start] === next[start])
      start++
    if (caret == null) {
      while (
        end > start &&
        nextEnd > start &&
        text[end - 1] === next[nextEnd - 1]
      ) {
        end--
        nextEnd--
      }
    }
    return replace(start, end, next.slice(start, nextEnd))
  }

  function copy(start: number, end: number) {
    const { from, to } = range(start, end)
    return raw.slice(from, to)
  }

  return { text, edit, replace, copy }
}
