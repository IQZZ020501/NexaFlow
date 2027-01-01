/* @jsxImportSource react */
import { afterEach, describe, expect, test } from "bun:test"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"

import { AppTooltipLayer } from "@/components/app/app-tooltip-layer"
import { Button } from "@/components/ui/button"
import { DisabledButtonHint } from "@/components/ui/disabled-button-hint"
import {
  computeTooltipPosition,
  extractVisibleText,
  isElementOverflowing,
  isMultiLineClamped,
  isSingleLineTruncatable,
  normalizeTooltipText,
  resolveTooltipTarget,
} from "@/lib/overflow-tooltip"

function setBoxMetrics(
  element: HTMLElement,
  metrics: {
    clientWidth?: number
    scrollWidth?: number
    clientHeight?: number
    scrollHeight?: number
    rect?: Partial<DOMRect>
  }
) {
  if (metrics.clientWidth !== undefined) {
    Object.defineProperty(element, "clientWidth", {
      value: metrics.clientWidth,
      configurable: true,
    })
  }
  if (metrics.scrollWidth !== undefined) {
    Object.defineProperty(element, "scrollWidth", {
      value: metrics.scrollWidth,
      configurable: true,
    })
  }
  if (metrics.clientHeight !== undefined) {
    Object.defineProperty(element, "clientHeight", {
      value: metrics.clientHeight,
      configurable: true,
    })
  }
  if (metrics.scrollHeight !== undefined) {
    Object.defineProperty(element, "scrollHeight", {
      value: metrics.scrollHeight,
      configurable: true,
    })
  }
  if (metrics.rect) {
    const rect = {
      x: metrics.rect.left ?? 100,
      y: metrics.rect.top ?? 120,
      top: metrics.rect.top ?? 120,
      bottom: metrics.rect.bottom ?? 144,
      left: metrics.rect.left ?? 100,
      right: metrics.rect.right ?? 260,
      width: metrics.rect.width ?? 160,
      height: metrics.rect.height ?? 24,
      toJSON: () => ({}),
    } as DOMRect
    element.getBoundingClientRect = () => rect
  }
}

function dispatchPointer(
  target: EventTarget,
  type: "pointerover" | "pointerout" | "pointerdown",
  init: { pointerType?: string; relatedTarget?: EventTarget | null } = {}
) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, "pointerType", {
    value: init.pointerType ?? "mouse",
  })
  if ("relatedTarget" in init) {
    Object.defineProperty(event, "relatedTarget", {
      value: init.relatedTarget ?? null,
    })
  }
  act(() => {
    target.dispatchEvent(event)
  })
}

async function waitMs(ms: number) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
}

afterEach(() => {
  cleanup()
})

describe("overflow-tooltip helpers", () => {
  test("normalizes whitespace and skips sr-only descendants", () => {
    expect(normalizeTooltipText("  hello   \n  world  ")).toBe("hello world")

    const button = document.createElement("button")
    button.innerHTML =
      '<!-- comment --><span>  Visible </span><span class="sr-only">Hidden</span><span>Text</span>'
    expect(extractVisibleText(button)).toBe("Visible Text")
  })

  test("detects single-line and multi-line truncation rules and overflow", () => {
    const single = document.createElement("span")
    single.className = "truncate"
    setBoxMetrics(single, { clientWidth: 100, scrollWidth: 160 })
    expect(isSingleLineTruncatable(single, getComputedStyle(single))).toBe(true)
    expect(isElementOverflowing(single, getComputedStyle(single))).toBe(true)

    setBoxMetrics(single, { clientWidth: 100, scrollWidth: 101 })
    expect(isElementOverflowing(single, getComputedStyle(single))).toBe(false)

    const cssEllipsis = document.createElement("span")
    expect(
      isSingleLineTruncatable(cssEllipsis, {
        textOverflow: "ellipsis",
      } as CSSStyleDeclaration)
    ).toBe(true)

    const clamped = document.createElement("p")
    clamped.className = "line-clamp-2"
    setBoxMetrics(clamped, { clientHeight: 40, scrollHeight: 84 })
    expect(isMultiLineClamped(clamped, getComputedStyle(clamped))).toBe(true)
    expect(isElementOverflowing(clamped, getComputedStyle(clamped))).toBe(true)

    setBoxMetrics(clamped, { clientHeight: 40, scrollHeight: 40 })
    expect(isElementOverflowing(clamped, getComputedStyle(clamped))).toBe(false)

    const webkitClamped = document.createElement("p")
    expect(
      isMultiLineClamped(webkitClamped, {
        webkitLineClamp: "3",
      } as CSSStyleDeclaration)
    ).toBe(true)
    expect(
      isMultiLineClamped(webkitClamped, {
        webkitLineClamp: "none",
      } as CSSStyleDeclaration)
    ).toBe(false)
  })

  test("positions tooltips above or below anchor within viewport bounds", () => {
    expect(
      computeTooltipPosition(
        { top: 200, bottom: 224, left: 300, width: 100 },
        { width: 120, height: 30 },
        { width: 1000, height: 800 }
      )
    ).toEqual({ top: 164, left: 290, side: "top" })

    // Flips below when near the top edge and clamps horizontal left edge.
    expect(
      computeTooltipPosition(
        { top: 10, bottom: 34, left: 4, width: 40 },
        { width: 120, height: 30 },
        { width: 1000, height: 800 }
      )
    ).toEqual({ top: 40, left: 8, side: "bottom" })

    // Clamps right edge and keeps top when neither side fits vertically.
    expect(
      computeTooltipPosition(
        { top: 10, bottom: 30, left: 950, width: 40 },
        { width: 120, height: 60 },
        { width: 1000, height: 50 }
      )
    ).toEqual({ top: 8, left: 872, side: "top" })
  })

  test("resolves overflow, distinct titles, redundant wrappers, and ignored targets", () => {
    const stashed = new WeakMap<HTMLElement, string>()
    expect(resolveTooltipTarget(null, stashed)).toBeNull()
    expect(resolveTooltipTarget(new EventTarget(), stashed)).toBeNull()

    const container = document.createElement("div")
    document.body.appendChild(container)
    try {
      // Text node inside truncated span
      const span = document.createElement("span")
      span.className = "truncate"
      span.textContent = "教育部人文社科基金-往年数据-2020.csv"
      setBoxMetrics(span, { clientWidth: 100, scrollWidth: 260 })
      container.appendChild(span)
      const fromTextNode = resolveTooltipTarget(span.firstChild, stashed)
      expect(fromTextNode?.kind).toBe("overflow")
      if (fromTextNode && fromTextNode.kind !== "suppress") {
        expect(fromTextNode.text).toBe("教育部人文社科基金-往年数据-2020.csv")
      }

      // Distinct richer title on truncated element shows even without overflow
      const richer = document.createElement("span")
      richer.className = "truncate"
      richer.title = "Full Document Title"
      richer.textContent = "Short"
      setBoxMetrics(richer, { clientWidth: 200, scrollWidth: 40 })
      container.appendChild(richer)
      const richerResolved = resolveTooltipTarget(richer, stashed)
      expect(richerResolved?.kind).toBe("title")
      if (richerResolved && richerResolved.kind !== "suppress") {
        expect(richerResolved.text).toBe("Full Document Title")
      }

      // Wrapper button with matching title and overflowing / non-overflowing child
      const wrapper = document.createElement("button")
      wrapper.title = "report-2026-annual.pdf"
      const srChild = document.createElement("span")
      srChild.className = "sr-only truncate"
      srChild.textContent = "report-2026-annual.pdf"
      const innerSpan = document.createElement("span")
      innerSpan.className = "truncate"
      innerSpan.textContent = "report-2026-annual.pdf"
      wrapper.appendChild(srChild)
      wrapper.appendChild(innerSpan)
      container.appendChild(wrapper)

      setBoxMetrics(innerSpan, { clientWidth: 200, scrollWidth: 120 })
      expect(resolveTooltipTarget(wrapper, stashed)?.kind).toBe("suppress")

      setBoxMetrics(innerSpan, { clientWidth: 80, scrollWidth: 220 })
      const wrapperOverflow = resolveTooltipTarget(wrapper, stashed)
      expect(wrapperOverflow?.kind).toBe("overflow")
      expect(wrapperOverflow?.anchor).toBe(innerSpan)

      // Keyboard focus finds overflowing descendant even without title (skipping sr-only)
      const focusBtn = document.createElement("button")
      const focusSr = document.createElement("span")
      focusSr.className = "sr-only truncate"
      focusSr.textContent = "Hidden overflow"
      setBoxMetrics(focusSr, { clientWidth: 10, scrollWidth: 100 })
      const focusLabel = document.createElement("span")
      focusLabel.className = "truncate"
      focusLabel.textContent = "Long folder name"
      setBoxMetrics(focusLabel, { clientWidth: 50, scrollWidth: 150 })
      focusBtn.appendChild(focusSr)
      focusBtn.appendChild(focusLabel)
      container.appendChild(focusBtn)
      const keyboardResolved = resolveTooltipTarget(focusBtn, stashed, {
        keyboardFocus: true,
      })
      expect(keyboardResolved?.kind).toBe("overflow")
      expect(keyboardResolved?.anchor).toBe(focusLabel)

      // Ignored tags and Radix tooltip trigger
      const input = document.createElement("input")
      input.title = "Input title"
      container.appendChild(input)
      expect(resolveTooltipTarget(input, stashed)).toBeNull()

      const iframe = document.createElement("iframe")
      iframe.title = "Embedded frame"
      expect(resolveTooltipTarget(iframe, stashed)).toBeNull()

      const radixTrigger = document.createElement("button")
      radixTrigger.setAttribute("data-slot", "tooltip-trigger")
      radixTrigger.title = "Managed by Radix"
      container.appendChild(radixTrigger)
      expect(resolveTooltipTarget(radixTrigger, stashed)).toBeNull()

      const srOnly = document.createElement("span")
      srOnly.className = "sr-only truncate"
      srOnly.textContent = "Hidden label"
      setBoxMetrics(srOnly, { clientWidth: 10, scrollWidth: 100 })
      container.appendChild(srOnly)
      expect(resolveTooltipTarget(srOnly, stashed)).toBeNull()
    } finally {
      container.remove()
    }
  })
})

describe("AppTooltipLayer", () => {
  test("uses accessible names only for icon-only actions, including responsive labels and links", async () => {
    render(
      <>
        <AppTooltipLayer />
        <DisabledButtonHint>
          <Button aria-label="Save">
            <svg>
              <path data-testid="glyph" />
            </svg>
            <span style={{ display: "none" }}>Save</span>
          </Button>
        </DisabledButtonHint>
        <a href="https://example.invalid/file" download>
          <svg />
          <span className="sr-only">Download</span>
        </a>
        <span id="label">Choose a color</span>
        <button aria-labelledby="label">
          <span />
        </button>
        <button aria-label="Edit project">
          <svg />
          Edit
        </button>
        <DisabledButtonHint reason="No changes">
          <Button disabled aria-label="Disabled">
            <svg />
          </Button>
        </DisabledButtonHint>
      </>
    )

    dispatchPointer(screen.getByTestId("glyph"), "pointerover")
    await waitMs(280)
    expect(screen.getByRole("tooltip").textContent).toBe("Save")
    dispatchPointer(screen.getByRole("link"), "pointerover")
    expect(screen.getByRole("tooltip").textContent).toBe("Download")
    fireEvent.keyDown(document, { key: "Tab" })
    fireEvent.focusIn(screen.getByRole("button", { name: "Choose a color" }))
    expect(screen.getByRole("tooltip").textContent).toBe("Choose a color")
    fireEvent.focusIn(screen.getByRole("button", { name: "Edit project" }))
    expect(screen.queryByRole("tooltip")).toBeNull()
    const disabled = screen.getByRole("button", { name: "Disabled" })
    expect(resolveTooltipTarget(disabled, new WeakMap())).toBeNull()
  })

  test("shows the full clipped text even when the title is an ID, and skips hidden content", () => {
    render(
      <>
        <AppTooltipLayer />
        <button title="Open" aria-describedby="hint">
          <span className="truncate" title="node-1">
            Long node name<span hidden>Private</span>
            <svg>
              <title>Icon</title>
            </svg>
          </span>
        </button>
      </>
    )
    const label = screen.getByText("Long node name")
    setBoxMetrics(label, { clientWidth: 60, scrollWidth: 110 })
    fireEvent.keyDown(document, { key: "Tab" })
    const button = screen.getByRole("button")
    fireEvent.focusIn(button)
    const tip = screen.getByRole("tooltip")
    expect(tip.textContent).toBe("Long node name")
    expect(button.getAttribute("aria-describedby")).toBe(`hint ${tip.id}`)
    expect(tip.parentElement?.style.pointerEvents).toBe("none")
    fireEvent.resize(window)
    expect(screen.queryByRole("tooltip")).toBeNull()
    expect(button.getAttribute("aria-describedby")).toBe("hint")
  })

  test("keeps a longer preview title and reads only the selected worksheet", () => {
    const full = "Annual report for all departments"
    render(
      <>
        <AppTooltipLayer />
        <button>
          <span className="line-clamp-2" title={full}>
            Annual report...
          </span>
        </button>
        <select className="truncate" defaultValue="b">
          <option value="a">Unselected</option>
          <option value="b">Selected sheet</option>
        </select>
      </>
    )
    const preview = screen.getByText("Annual report...")
    setBoxMetrics(preview, { clientHeight: 40, scrollHeight: 80 })
    fireEvent.keyDown(document, { key: "Tab" })
    fireEvent.focusIn(screen.getByRole("button"))
    expect(screen.getByRole("tooltip").textContent).toBe(full)

    const select = screen.getByRole("combobox")
    setBoxMetrics(select, { clientWidth: 40, scrollWidth: 110 })
    fireEvent.focusIn(select)
    expect(screen.getByRole("tooltip").textContent).toBe("Selected sheet")
  })

  test("shows tooltip only when truncated, suppresses redundant native title, and restores it", async () => {
    render(
      <>
        <AppTooltipLayer />
        <div>
          <span data-testid="overflow-no-title" className="truncate">
            教育部人文社科基金-往年数据-2020.csv
          </span>
          <span
            data-testid="overflow-with-title"
            className="truncate"
            title="长文件说明.docx"
          >
            长文件说明.docx
          </span>
          <span
            data-testid="fit-with-title"
            className="truncate"
            title="short.pdf"
          >
            short.pdf
          </span>
          <div data-testid="plain">plain area</div>
        </div>
      </>
    )

    const overflowNoTitle = screen.getByTestId("overflow-no-title")
    const overflowWithTitle = screen.getByTestId("overflow-with-title")
    const fitWithTitle = screen.getByTestId("fit-with-title")
    const plain = screen.getByTestId("plain")

    setBoxMetrics(overflowNoTitle, {
      clientWidth: 100,
      scrollWidth: 260,
      rect: { top: 200, bottom: 220, left: 100, width: 100 },
    })
    setBoxMetrics(overflowWithTitle, {
      clientWidth: 80,
      scrollWidth: 200,
      rect: { top: 240, bottom: 260, left: 100, width: 80 },
    })
    setBoxMetrics(fitWithTitle, {
      clientWidth: 160,
      scrollWidth: 60,
      rect: { top: 280, bottom: 300, left: 100, width: 160 },
    })

    // Hovering overflowing text without `title` shows custom tooltip after delay.
    dispatchPointer(overflowNoTitle, "pointerover")
    // Re-entering the same pending target keeps the existing timer.
    dispatchPointer(overflowNoTitle, "pointerover")
    expect(screen.queryByRole("tooltip")).toBeNull()
    await waitMs(280)
    const tip = screen.getByRole("tooltip")
    expect(tip.textContent).toBe("教育部人文社科基金-往年数据-2020.csv")
    expect(tip.className).toContain("bg-popover")
    expect(tip.className).toContain("text-popover-foreground")

    // Re-entering the active target keeps it open without blinking.
    dispatchPointer(overflowNoTitle, "pointerover")
    expect(screen.getByRole("tooltip").textContent).toBe(
      "教育部人文社科基金-往年数据-2020.csv"
    )

    // Moving immediately to another overflowing item opens without waiting 250ms
    // and stashes its native title so the browser cannot show a duplicate.
    dispatchPointer(overflowWithTitle, "pointerover")
    expect(screen.getByRole("tooltip").textContent).toBe("长文件说明.docx")
    expect(overflowWithTitle.getAttribute("title")).toBeNull()

    // Moving to a non-overflowing truncated item hides the tooltip and suppresses
    // its redundant native title while hovered, restoring the previous item's title.
    dispatchPointer(fitWithTitle, "pointerover")
    expect(screen.queryByRole("tooltip")).toBeNull()
    expect(overflowWithTitle.getAttribute("title")).toBe("长文件说明.docx")
    expect(fitWithTitle.getAttribute("title")).toBeNull()

    // Moving to a plain area restores the suppressed title.
    dispatchPointer(plain, "pointerover")
    expect(fitWithTitle.getAttribute("title")).toBe("short.pdf")

    // Hovering and cancelling before delay fires does not open tooltip.
    await waitMs(320)
    dispatchPointer(overflowNoTitle, "pointerover")
    dispatchPointer(plain, "pointerover")
    await waitMs(280)
    expect(screen.queryByRole("tooltip")).toBeNull()
  })

  test("handles icon buttons, touch filtering, keyboard focus, and dismissal events", async () => {
    const view = render(
      <>
        <AppTooltipLayer />
        <button type="button" data-testid="icon-btn" title="关闭">
          <svg data-testid="icon-svg" aria-hidden="true" />
          <span className="sr-only">关闭</span>
        </button>
        <button type="button" data-testid="truncated-btn">
          <span data-testid="truncated-label" className="truncate">
            超长侧栏文件夹名称
          </span>
        </button>
        <button type="button" data-testid="plain-btn">
          普通按钮
        </button>
      </>
    )

    const iconBtn = screen.getByTestId("icon-btn")
    const iconSvg = screen.getByTestId("icon-svg")
    const truncatedBtn = screen.getByTestId("truncated-btn")
    const truncatedLabel = screen.getByTestId("truncated-label")
    const plainBtn = screen.getByTestId("plain-btn")
    setBoxMetrics(iconBtn, {
      rect: { top: 150, bottom: 182, left: 120, width: 32 },
    })
    setBoxMetrics(truncatedLabel, {
      clientWidth: 60,
      scrollWidth: 180,
      rect: { top: 200, bottom: 224, left: 40, width: 60 },
    })

    // Touch events never open hover tooltips.
    dispatchPointer(iconBtn, "pointerover", { pointerType: "touch" })
    dispatchPointer(iconBtn, "pointerout", { pointerType: "touch" })
    await waitMs(280)
    expect(screen.queryByRole("tooltip")).toBeNull()
    expect(iconBtn.getAttribute("title")).toBe("关闭")

    // Hovering nested SVG inside icon button opens tooltip and stashes native title.
    dispatchPointer(iconSvg, "pointerover")
    await waitMs(280)
    expect(screen.getByRole("tooltip").textContent).toBe("关闭")
    expect(iconBtn.getAttribute("title")).toBeNull()

    // Moving within the same button keeps the tooltip visible.
    dispatchPointer(iconSvg, "pointerout", { relatedTarget: iconBtn })
    expect(screen.getByRole("tooltip").textContent).toBe("关闭")

    // Pointer down closes tooltip immediately and restores title.
    dispatchPointer(iconBtn, "pointerdown")
    expect(screen.queryByRole("tooltip")).toBeNull()
    expect(iconBtn.getAttribute("title")).toBe("关闭")

    // Focus after mouse pointerdown does not immediately reopen tooltip.
    fireEvent.focusIn(iconBtn)
    expect(screen.queryByRole("tooltip")).toBeNull()

    // Keyboard navigation opens tooltip immediately on focusin.
    fireEvent.keyDown(document, { key: "Tab" })
    fireEvent.focusIn(truncatedBtn)
    expect(screen.getByRole("tooltip").textContent).toBe("超长侧栏文件夹名称")

    // Focusing a non-truncated plain button hides the active tooltip.
    fireEvent.focusIn(plainBtn)
    expect(screen.queryByRole("tooltip")).toBeNull()

    // Escape closes tooltip.
    fireEvent.keyDown(document, { key: "Tab" })
    fireEvent.focusIn(truncatedBtn)
    expect(screen.getByRole("tooltip").textContent).toBe("超长侧栏文件夹名称")
    fireEvent.keyDown(document, { key: "Escape" })
    expect(screen.queryByRole("tooltip")).toBeNull()

    // Scroll and focusout also close tooltips.
    fireEvent.keyDown(document, { key: "Tab" })
    fireEvent.focusIn(iconBtn)
    expect(screen.getByRole("tooltip").textContent).toBe("关闭")
    act(() => {
      window.dispatchEvent(new Event("scroll"))
    })
    expect(screen.queryByRole("tooltip")).toBeNull()

    fireEvent.keyDown(document, { key: "Tab" })
    fireEvent.focusIn(iconBtn)
    expect(screen.getByRole("tooltip").textContent).toBe("关闭")
    fireEvent.focusOut(iconBtn)
    expect(screen.queryByRole("tooltip")).toBeNull()

    // Leaving window (`relatedTarget: null`) restores stashed title and hides tooltip.
    dispatchPointer(iconBtn, "pointerover")
    await waitMs(280)
    expect(screen.getByRole("tooltip").textContent).toBe("关闭")
    dispatchPointer(iconBtn, "pointerout", { relatedTarget: null })
    expect(screen.queryByRole("tooltip")).toBeNull()
    expect(iconBtn.getAttribute("title")).toBe("关闭")

    // Does not clobber a title updated by React while stashed.
    dispatchPointer(iconBtn, "pointerover")
    expect(iconBtn.getAttribute("title")).toBeNull()
    iconBtn.setAttribute("title", "新标题")
    view.unmount()
    expect(iconBtn.getAttribute("title")).toBe("新标题")
  })
})
