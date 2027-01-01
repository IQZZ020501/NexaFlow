/* @jsxImportSource react */
import { afterEach, expect, mock, test } from "bun:test"
import { act } from "@testing-library/react"

import { ConversationTurnWindow } from "@/components/agents/conversation-turn-window"
import { cleanup, render, screen } from "./helpers/dom"

const original = globalThis.IntersectionObserver

afterEach(() => {
  cleanup()
  globalThis.IntersectionObserver = original
})

test("offscreen turns preserve scroll height and never unmount a focused action", () => {
  const disconnect = mock(() => {})
  const observe = mock((_target: Element) => {})
  let callback: IntersectionObserverCallback
  let observer: IntersectionObserver
  let root: IntersectionObserverInit["root"]
  globalThis.IntersectionObserver = class {
    constructor(
      cb: IntersectionObserverCallback,
      options?: IntersectionObserverInit
    ) {
      root = options?.root
      callback = cb
      observer = this as unknown as IntersectionObserver
    }
    observe = observe
    disconnect = disconnect
  } as unknown as typeof IntersectionObserver

  const view = (enabled: boolean) => (
    <div data-conversation-scroll="">
      <ConversationTurnWindow enabled={enabled}>
        <button>Download report</button>
      </ConversationTurnWindow>
    </div>
  )
  const { container, rerender } = render(view(true))
  const placeholder = observe.mock.calls[0][0] as HTMLDivElement
  expect(root).toBe(container.firstElementChild)
  const change = (isIntersecting: boolean) =>
    act(() =>
      callback(
        [
          {
            isIntersecting,
            boundingClientRect: { height: 285 },
          } as IntersectionObserverEntry,
        ],
        observer
      )
    )
  const download = screen.getByRole("button")
  download.focus()
  change(false)
  expect(document.activeElement).toBe(download)
  download.blur()
  change(false)
  expect(screen.queryByRole("button")).toBeNull()
  expect(placeholder.style.height).toBe("285px")
  change(true)
  expect(screen.getByRole("button").textContent).toBe("Download report")
  expect(placeholder.style.height).toBe("")
  change(false)
  rerender(view(false))
  expect(screen.getByRole("button")).toBeTruthy()
  expect(disconnect).toHaveBeenCalledTimes(1)
})
