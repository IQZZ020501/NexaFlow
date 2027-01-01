"use client"

import * as React from "react"
import { createPortal } from "react-dom"

import { tooltipSurfaceClass } from "@/components/ui/tooltip"
import {
  computeTooltipPosition,
  resolveTooltipTarget,
  TOOLTIP_OFFSET,
  tooltipMaxHeight,
} from "@/lib/overflow-tooltip"
import { cn } from "@/lib/utils"

const SHOW_DELAY_MS = 250
const SKIP_DELAY_WINDOW_MS = 300

type ActiveTooltip = {
  anchor: HTMLElement
  text: string
  trigger: HTMLElement
}

/** One delegated tooltip also covers menus, dialogs and dynamically rendered rows. */
export function AppTooltipLayer() {
  const [active, setActive] = React.useState<ActiveTooltip | null>(null)
  const tooltipRef = React.useRef<HTMLDivElement>(null)
  const contentRef = React.useRef<HTMLDivElement>(null)
  const id = React.useId()

  React.useEffect(() => {
    const titles = new Map<HTMLElement, string>()
    let timer: ReturnType<typeof setTimeout> | undefined
    let current: ActiveTooltip | null = null
    let pending: ActiveTooltip | null = null
    let lastClosedAt = 0
    let keyboard = false

    // Suppress inherited native tooltips only while hovering. A React update
    // that supplied a different title takes precedence when leaving the item.
    function syncTitles(targets: HTMLElement[] = []) {
      for (const [element, title] of titles) {
        if (targets.includes(element)) continue
        if (!element.hasAttribute("title")) element.title = title
        titles.delete(element)
      }
      for (const element of targets) {
        if (!element.title) continue
        titles.set(element, element.title)
        element.removeAttribute("title")
      }
    }

    function close(skipDelay = false) {
      clearTimeout(timer)
      pending = null
      if (!current) return
      lastClosedAt = skipDelay ? Date.now() : 0
      current = null
      setActive(null)
    }

    function dismiss() {
      close()
      syncTitles()
    }

    function show(target: EventTarget | null, keyboardFocus: boolean) {
      const resolved = resolveTooltipTarget(target, titles, { keyboardFocus })
      if (!keyboardFocus) syncTitles(resolved?.stashTargets)
      if (!resolved || resolved.kind === "suppress") {
        close(!keyboardFocus)
        return
      }
      const { anchor, text } = resolved
      const trigger =
        keyboardFocus && target instanceof HTMLElement ? target : anchor
      if (current?.trigger === trigger && current.text === text) return
      if (!keyboardFocus && pending?.anchor === anchor && pending.text === text)
        return
      clearTimeout(timer)
      pending = { anchor, text, trigger }
      const open = () => {
        if (!pending?.anchor.isConnected) return dismiss()
        current = pending
        pending = null
        setActive(current)
      }
      if (
        keyboardFocus ||
        current ||
        Date.now() - lastClosedAt < SKIP_DELAY_WINDOW_MS
      ) {
        open()
      } else {
        timer = setTimeout(open, SHOW_DELAY_MS)
      }
    }

    function insideTooltip(target: EventTarget | null) {
      return target instanceof Node && tooltipRef.current?.contains(target)
    }

    function handlePointerOver(event: PointerEvent) {
      if (event.pointerType === "touch" || insideTooltip(event.target)) return
      show(event.target, false)
    }

    function handlePointerOut(event: PointerEvent) {
      if (event.pointerType === "touch" || insideTooltip(event.relatedTarget))
        return
      if (
        event.relatedTarget instanceof Node &&
        (current ?? pending)?.anchor.contains(event.relatedTarget)
      )
        return
      close(true)
      syncTitles()
    }

    function handlePointerDown(event: PointerEvent) {
      keyboard = false
      if (!insideTooltip(event.target)) dismiss()
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") return dismiss()
      keyboard = true
    }

    function handleFocusIn(event: FocusEvent) {
      if (keyboard) show(event.target, true)
    }

    function handleScroll(event: Event) {
      if (!insideTooltip(event.target)) dismiss()
    }

    const controller = new AbortController()
    const capture = { capture: true, signal: controller.signal }
    document.addEventListener("pointerover", handlePointerOver, capture)
    document.addEventListener("pointerout", handlePointerOut, capture)
    document.addEventListener("pointerdown", handlePointerDown, capture)
    document.addEventListener("keydown", handleKeyDown, capture)
    document.addEventListener("focusin", handleFocusIn, capture)
    document.addEventListener("focusout", dismiss, capture)
    window.addEventListener("scroll", handleScroll, capture)
    window.addEventListener("resize", dismiss, { signal: controller.signal })
    window.addEventListener("blur", dismiss, { signal: controller.signal })

    return () => {
      controller.abort()
      clearTimeout(timer)
      syncTitles()
    }
  }, [])

  React.useLayoutEffect(() => {
    const tooltip = tooltipRef.current
    const content = contentRef.current
    if (!active || !tooltip || !content) return
    const { anchor, trigger } = active
    const rect = anchor.getBoundingClientRect()
    content.style.maxHeight = `${tooltipMaxHeight(rect, window.innerHeight)}px`
    content.scrollTop = 0
    const position = computeTooltipPosition(
      rect,
      content.getBoundingClientRect(),
      { width: window.innerWidth, height: window.innerHeight }
    )
    tooltip.style.left = `${position.left}px`
    tooltip.dataset.side = position.side
    // Let the pointer pass through to adjacent controls unless the user needs
    // to cross the gap to scroll the full text.
    tooltip.style.pointerEvents =
      content.scrollHeight > content.clientHeight ? "auto" : "none"
    tooltip.style.paddingTop =
      position.side === "bottom" ? `${TOOLTIP_OFFSET}px` : ""
    tooltip.style.paddingBottom =
      position.side === "top" ? `${TOOLTIP_OFFSET}px` : ""
    tooltip.style.top = `${position.top - (position.side === "bottom" ? TOOLTIP_OFFSET : 0)}px`

    const previous = trigger.getAttribute("aria-describedby")
    const description = previous ? `${previous} ${id}` : id
    trigger.setAttribute("aria-describedby", description)
    return () => {
      if (trigger.getAttribute("aria-describedby") !== description) return
      if (previous) trigger.setAttribute("aria-describedby", previous)
      else trigger.removeAttribute("aria-describedby")
    }
  }, [active, id])

  if (!active) return null

  return createPortal(
    <div
      ref={tooltipRef}
      data-slot="app-tooltip-content"
      className="fixed top-0 left-0 z-[70] w-max max-w-[min(24rem,calc(100vw-1.5rem))]"
    >
      <div
        ref={contentRef}
        id={id}
        role="tooltip"
        className={cn(
          tooltipSurfaceClass,
          "overflow-y-auto overscroll-contain whitespace-pre-wrap"
        )}
      >
        {active.text}
      </div>
    </div>,
    document.body
  )
}
