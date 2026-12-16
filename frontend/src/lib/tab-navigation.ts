import type { KeyboardEvent } from "react"

/** Move focus and activate the adjacent tab in a single-level tab list. */
export function navigateTabs(event: KeyboardEvent<HTMLElement>) {
  if (
    event.defaultPrevented ||
    event.ctrlKey ||
    event.altKey ||
    event.metaKey ||
    event.shiftKey
  )
    return
  const list = event.currentTarget
  const vertical = list.getAttribute("aria-orientation") === "vertical"
  const tabs = Array.from(
    list.querySelectorAll<HTMLElement>('[role="tab"]:not(:disabled)')
  )
  const index = tabs.findIndex((tab) => tab === event.target)
  if (index < 0) return

  let next: number
  switch (event.key) {
    case "Home":
      next = 0
      break
    case "End":
      next = tabs.length - 1
      break
    case vertical ? "ArrowDown" : "ArrowRight":
      next = (index + 1) % tabs.length
      break
    case vertical ? "ArrowUp" : "ArrowLeft":
      next = (index + tabs.length - 1) % tabs.length
      break
    case " ":
      // Buttons support Space natively. Links with role="tab" need it too.
      if (tabs[index].tagName !== "A") return
      next = index
      break
    default:
      return
  }
  event.preventDefault()
  tabs[next].focus()
  tabs[next].click()
}
