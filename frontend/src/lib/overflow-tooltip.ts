const LINE_CLAMP_CLASS = /^line-clamp-[1-9]\d*$/
export const TOOLTIP_OFFSET = 6
const VIEWPORT_PADDING = 8
const OVERFLOW_TOLERANCE = 1

export type TooltipResolution =
  | {
      kind: "overflow" | "title" | "icon"
      anchor: HTMLElement
      text: string
      stashTargets: HTMLElement[]
    }
  | {
      kind: "suppress"
      anchor: HTMLElement
      stashTargets: HTMLElement[]
    }

/** Collapses whitespace so DOM text and `title` values can be compared reliably. */
export function normalizeTooltipText(value: string): string {
  return value.replace(/\s+/g, " ").trim()
}

/** Ignore decorative icons, inaccessible variants and screen-reader labels. */
export function extractVisibleText(element: HTMLElement): string {
  if (element instanceof HTMLSelectElement) {
    const option = element.options[element.selectedIndex]
    return option?.label || option?.text || ""
  }
  const parts: string[] = []
  function visit(node: Node) {
    if (node.nodeType === Node.TEXT_NODE) {
      parts.push(node.textContent ?? "")
      return
    }
    if (
      !(node instanceof HTMLElement) ||
      node.hidden ||
      node.classList.contains("sr-only")
    )
      return
    if (node !== element) {
      const style = getComputedStyle(node)
      if (style.display === "none" || style.visibility === "hidden") return
    }
    node.childNodes.forEach(visit)
  }
  visit(element)
  return normalizeTooltipText(parts.join(""))
}

function iconLabel(element: HTMLElement) {
  if (!element.matches('button, a[href], [role="button"]')) return ""
  const label =
    element
      .getAttribute("aria-labelledby")
      ?.split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent)
      .join(" ")
      .trim() ||
    element.getAttribute("aria-label") ||
    element.querySelector(".sr-only, svg title")?.textContent ||
    element.querySelector("img")?.alt
  if (!label || extractVisibleText(element)) return ""
  return normalizeTooltipText(label)
}

/** Returns true when CSS configures single-line ellipsis truncation on the element. */
export function isSingleLineTruncatable(
  element: HTMLElement,
  style: CSSStyleDeclaration
): boolean {
  return (
    style.textOverflow === "ellipsis" || element.classList.contains("truncate")
  )
}

/** Returns true when CSS configures multi-line clamping on the element. */
export function isMultiLineClamped(
  element: HTMLElement,
  style: CSSStyleDeclaration
): boolean {
  const clamp = style.webkitLineClamp
  if (clamp && clamp !== "none" && clamp !== "0") return true
  for (const token of element.classList) {
    if (LINE_CLAMP_CLASS.test(token)) return true
  }
  return false
}

/** Returns true when a truncatable element's content overflows its visible box. */
export function isElementOverflowing(
  element: HTMLElement,
  style: CSSStyleDeclaration
): boolean {
  const clamped = isMultiLineClamped(element, style)
  if (
    clamped &&
    element.scrollHeight > element.clientHeight + OVERFLOW_TOLERANCE
  )
    return true
  if (!clamped && !isSingleLineTruncatable(element, style)) return false
  if (element.scrollWidth > element.clientWidth + OVERFLOW_TOLERANCE)
    return true
  // Native selects do not include the clipped option text in scrollWidth.
  if (element instanceof HTMLSelectElement && element.clientWidth) {
    const context = document.createElement("canvas").getContext("2d")
    if (context) {
      context.font = style.font
      const available =
        element.clientWidth -
        parseFloat(style.paddingLeft) -
        parseFloat(style.paddingRight)
      return context.measureText(extractVisibleText(element)).width > available
    }
  }
  return false
}

function isTruncatable(
  element: HTMLElement,
  style: CSSStyleDeclaration
): boolean {
  return (
    isSingleLineTruncatable(element, style) ||
    isMultiLineClamped(element, style)
  )
}

function isEditableOrIgnoredTag(element: HTMLElement): boolean {
  return (
    element.tagName === "INPUT" ||
    element.tagName === "TEXTAREA" ||
    element.tagName === "IFRAME" ||
    element.isContentEditable
  )
}

type StashedTitles = Pick<Map<HTMLElement, string>, "get">

function readEffectiveTitle(element: HTMLElement, stashed: StashedTitles) {
  return (element.getAttribute("title") ?? stashed.get(element) ?? "").trim()
}

function collectTitleAncestors(start: HTMLElement, stashed: StashedTitles) {
  const targets: HTMLElement[] = []
  for (
    let node: HTMLElement | null = start;
    node && node !== document.body;
    node = node.parentElement
  ) {
    if (readEffectiveTitle(node, stashed)) targets.push(node)
  }
  return targets
}

/** A longer title can contain the rest of a manually shortened preview or a full path. */
function overflowText(text: string, title: string) {
  const prefix = text.replace(/(?:…|\.\.\.)$/, "")
  return title && normalizeTooltipText(title).includes(prefix) ? title : text
}

const managedSelector =
  '[data-slot="tooltip-content"], [data-slot="tooltip-trigger"], [data-slot="app-tooltip-content"], [data-overflow-tooltip="ignore"]'

// A wrapper may repeat its child's title. Keyboard users focus the wrapper
// rather than the clipped text, so also check labels without a matching title.
function findClippedLabel(
  container: HTMLElement,
  title: string,
  focused: boolean,
  stashed: StashedTitles
) {
  let matchesTitle = false
  for (const child of container.querySelectorAll("*")) {
    if (
      !(child instanceof HTMLElement) ||
      child.hidden ||
      child.classList.contains("sr-only")
    )
      continue
    const style = getComputedStyle(child)
    if (
      !isTruncatable(child, style) ||
      style.display === "none" ||
      style.visibility === "hidden"
    )
      continue
    const text = extractVisibleText(child)
    if (!text) continue
    if (text === title) matchesTitle = true
    if (!focused && text !== title) continue
    const full = overflowText(text, readEffectiveTitle(child, stashed) || title)
    if (isElementOverflowing(child, style) || full !== text) {
      return { anchor: child, text: full }
    }
  }
  return matchesTitle ? { anchor: container, text: "" } : null
}

/** Resolve only the hovered ancestry or the contents of a focused control. */
export function resolveTooltipTarget(
  rawTarget: EventTarget | null,
  stashed: StashedTitles,
  options?: { keyboardFocus?: boolean }
): TooltipResolution | null {
  let target = rawTarget instanceof Node ? rawTarget : null
  while (target && !(target instanceof HTMLElement))
    target = target.parentElement
  if (
    !target ||
    target.closest(managedSelector) ||
    isEditableOrIgnoredTag(target)
  )
    return null

  const result = (
    kind: "overflow" | "title" | "icon",
    anchor: HTMLElement,
    text: string
  ): TooltipResolution => ({
    kind,
    anchor,
    text,
    stashTargets: collectTitleAncestors(target, stashed),
  })

  let redundant: HTMLElement | null = null
  for (
    let node: HTMLElement | null = target;
    node && node !== document.body;
    node = node.parentElement
  ) {
    if (node.classList.contains("sr-only")) continue
    const style = getComputedStyle(node)
    const title = readEffectiveTitle(node, stashed)
    const normalized = normalizeTooltipText(title)
    if (isTruncatable(node, style)) {
      const text = extractVisibleText(node)
      if (text && isElementOverflowing(node, style)) {
        return result("overflow", node, overflowText(text, title))
      }
      if (title && normalized !== text) return result("title", node, title)
      if (title) redundant ??= node
    } else {
      const focused = Boolean(
        options?.keyboardFocus &&
        node === target &&
        node.matches(
          'button, a[href], summary, [role="button"], [role^="menuitem"], [role="option"], [role="tab"], [tabindex="0"]'
        )
      )
      if (title || focused) {
        const label = findClippedLabel(node, normalized, focused, stashed)
        if (label?.text) return result("overflow", label.anchor, label.text)
        if (title && !label) return result("title", node, title)
        if (label) redundant ??= node
      }
    }
    if (!title) {
      const label = iconLabel(node)
      if (label) return result("icon", node, label)
    }
  }

  return redundant
    ? {
        kind: "suppress",
        anchor: redundant,
        stashTargets: collectTitleAncestors(target, stashed),
      }
    : null
}

/** Keep long text scrollable on the roomier side of the trigger. */
export function tooltipMaxHeight(
  rect: Pick<DOMRect, "top" | "bottom">,
  viewportHeight: number
) {
  const space = Math.max(rect.top, viewportHeight - rect.bottom)
  return Math.max(48, space - TOOLTIP_OFFSET - VIEWPORT_PADDING)
}

/** Positions a floating tooltip above or below its anchor within viewport bounds. */
export function computeTooltipPosition(
  anchorRect: Pick<DOMRect, "top" | "bottom" | "left" | "width">,
  tooltipRect: Pick<DOMRect, "width" | "height">,
  viewport: { width: number; height: number }
): { top: number; left: number; side: "top" | "bottom" } {
  const aboveTop = anchorRect.top - tooltipRect.height - TOOLTIP_OFFSET
  const belowTop = anchorRect.bottom + TOOLTIP_OFFSET
  const fitsAbove = aboveTop >= VIEWPORT_PADDING
  const fitsBelow =
    belowTop + tooltipRect.height <= viewport.height - VIEWPORT_PADDING
  const side: "top" | "bottom" = fitsAbove || !fitsBelow ? "top" : "bottom"
  const rawTop = side === "top" ? aboveTop : belowTop
  const maxTop = Math.max(
    VIEWPORT_PADDING,
    viewport.height - tooltipRect.height - VIEWPORT_PADDING
  )
  const top = Math.min(Math.max(rawTop, VIEWPORT_PADDING), maxTop)

  const centeredLeft =
    anchorRect.left + anchorRect.width / 2 - tooltipRect.width / 2
  const maxLeft = Math.max(
    VIEWPORT_PADDING,
    viewport.width - tooltipRect.width - VIEWPORT_PADDING
  )
  const left = Math.min(Math.max(centeredLeft, VIEWPORT_PADDING), maxLeft)

  return { top, left, side }
}
