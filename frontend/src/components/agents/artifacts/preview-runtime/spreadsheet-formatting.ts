import type {
  ConditionalFormattingOptions,
  ConditionalFormattingRule,
  Cvfo,
  DataBarRuleType,
  Worksheet,
} from "exceljs"

export const MAX_ROWS = 501
export const MAX_COLUMNS = 50

export function color(argb?: string) {
  return argb && /^[a-f\d]{8}$/i.test(argb) ? `#${argb.slice(2)}` : ""
}

// ExcelJS exposes these on loaded worksheets but omits them from its types.
type Sheet = Worksheet & {
  conditionalFormattings?: ConditionalFormattingOptions[]
}
type Style = Partial<
  Pick<
    CSSStyleDeclaration,
    "backgroundColor" | "backgroundImage" | "color" | "fontWeight"
  >
>

function column(name: string) {
  return name.length === 1 ? name.charCodeAt(0) - 64 : name.charCodeAt(1) - 38
}

function numberAt(sheet: Sheet, row: number, col: number) {
  const cell = sheet.getCell(row, col)
  const value = cell.result ?? cell.value
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

function threshold(point: Cvfo, values: number[]) {
  const min = values[0],
    max = values[values.length - 1]
  if (point.type === "min") return min
  if (point.type === "max") return max
  const n = point.value
  if (n == null || !Number.isFinite(n)) return NaN
  if (point.type === "num") return n
  if (n < 0 || n > 100) return NaN
  if (point.type === "percent") return min + ((max - min) * n) / 100
  if (point.type !== "percentile") return NaN
  const pos = ((values.length - 1) * n) / 100
  const low = values[Math.floor(pos)]
  return low + (values[Math.ceil(pos)] - low) * (pos % 1)
}

function numericScale(rule: ConditionalFormattingRule, values: number[]) {
  if ((rule.type !== "colorScale" && rule.type !== "dataBar") || !values.length)
    return
  if (!rule.cfvo || ![2, 3].includes(rule.cfvo.length)) return
  values.sort((a, b) => a - b)
  const stops = rule.cfvo.map((point) => threshold(point, values))
  if (
    !stops.every((n, i) => Number.isFinite(n) && (!i || n >= stops[i - 1])) ||
    stops[0] === stops.at(-1)
  )
    return
  if (rule.type === "dataBar") {
    const tint = color(
      (rule as DataBarRuleType & { color?: { argb?: string } }).color?.argb
    )
    if (!tint || stops[0] < 0 || stops.length !== 2) return
    return (value: number): Style => {
      const width =
        100 *
        Math.min(1, Math.max(0, (value - stops[0]) / (stops[1] - stops[0])))
      return {
        backgroundImage:
          "linear-gradient(to right, " +
          tint +
          "88 " +
          width +
          "%, transparent " +
          width +
          "%)",
      }
    }
  }
  const colors = rule.color?.map((c) => color(c.argb))
  if (!colors || colors.length !== stops.length || colors.some((c) => !c))
    return
  return (value: number): Style => {
    const index = stops.length === 3 && value > stops[1] ? 1 : 0
    const ratio = Math.min(
      1,
      Math.max(
        0,
        (value - stops[index]) / (stops[index + 1] - stops[index] || 1)
      )
    )
    const channels = [1, 3, 5].map((offset) => {
      const a = parseInt(colors[index].slice(offset, offset + 2), 16)
      const b = parseInt(colors[index + 1].slice(offset, offset + 2), 16)
      return Math.round(a + (b - a) * ratio)
    })
    return { backgroundColor: "rgb(" + channels.join(",") + ")" }
  }
}

function comparison(rule: ConditionalFormattingRule, firstRow: number) {
  if (rule.type !== "cellIs" && rule.type !== "expression") return
  const text = String(rule.formulae?.[0] ?? "")
  // Accept only a fixed-column comparison relative to the current row.
  // Workbook formulas, links and macros are never evaluated.
  const match =
    /^\$([A-Z]|A[A-X])([1-9]\d{0,2})(>=|<=|<>|=|>|<)(-?\d+(?:\.\d+)?)$/.exec(
      text
    )
  if (rule.type === "expression" && (!match || Number(match[2]) !== firstRow))
    return
  if (rule.type === "cellIs" && !/^-?\d+(?:\.\d+)?$/.test(text)) return
  const target = Number(match?.[4] ?? text)
  if (!Number.isFinite(target)) return
  const style: Style = {}
  const { font, fill } = rule.style ?? {}
  if (font?.bold) style.fontWeight = "700"
  if (color(font?.color?.argb)) style.color = color(font?.color?.argb)
  if (
    fill?.type === "pattern" &&
    fill.pattern === "solid" &&
    color(fill.fgColor?.argb)
  )
    style.backgroundColor = color(fill.fgColor?.argb)
  const op = match?.[3] ?? (rule.type === "cellIs" ? rule.operator : undefined)
  return {
    col: match ? column(match[1]) : undefined,
    apply(value: number) {
      switch (op) {
        case "<":
        case "lessThan":
          return value < target ? style : undefined
        case ">":
        case "greaterThan":
          return value > target ? style : undefined
        case ">=":
        case "greaterThanOrEqual":
          return value >= target ? style : undefined
        case "<=":
        case "lessThanOrEqual":
          return value <= target ? style : undefined
        case "=":
        case "equal":
          return value === target ? style : undefined
        case "<>":
        case "notEqual":
          return value !== target ? style : undefined
      }
    },
  }
}

export function conditionalStyles(sheet: Sheet) {
  const styles = new Map<number, Style>()
  // Cap both the rule count and total work for overlapping ranges.
  let remaining = MAX_ROWS * MAX_COLUMNS * 4
  const rules = (sheet.conditionalFormattings ?? [])
    .slice(0, 32)
    .flatMap(({ ref, rules }) =>
      rules.slice(0, 8).map((rule) => ({ ref, rule }))
    )
    .sort((a, b) => a.rule.priority - b.rule.priority)
  for (const { ref, rule } of rules) {
    const range =
      /^([A-Z]|A[A-X])([1-9]\d{0,2}):([A-Z]|A[A-X])([1-9]\d{0,2})$/.exec(ref)
    if (!range) continue
    const left = column(range[1]),
      right = column(range[3])
    const first = Number(range[2]),
      last = Number(range[4])
    if (
      last < first ||
      right < left ||
      last > MAX_ROWS ||
      last > sheet.rowCount ||
      right > sheet.columnCount
    )
      continue
    remaining -= (last - first + 1) * (right - left + 1)
    if (remaining < 0) break
    const check = comparison(rule, first)
    if (!check && rule.type !== "colorScale" && rule.type !== "dataBar")
      continue
    const cells = new Map<number, number>()
    for (let row = first; row <= last; row++) {
      for (let col = left; col <= right; col++) {
        const value = numberAt(sheet, row, check?.col ?? col)
        if (value !== null) cells.set((row - 1) * MAX_COLUMNS + col, value)
      }
    }
    const apply = check?.apply ?? numericScale(rule, [...cells.values()])
    if (!apply) continue
    for (const [key, value] of cells) {
      const style = apply(value)
      if (style) styles.set(key, { ...style, ...styles.get(key) })
    }
  }
  return styles
}
