"use client"

import * as React from "react"

/**
 * Matches phones and everything narrower than Tailwind's `md` breakpoint.
 *
 * Lists render only the card or table representation, keeping duplicate
 * content out of both the accessibility tree and DOM queries. Wider
 * viewports may still need cards when the list shares space with a sidebar.
 */
export const PHONE_LIST_QUERY = "(max-width: 767.98px)"

/**
 * Matches phones and everything narrower than Tailwind's `sm` breakpoint,
 * where the header navigation is replaced by the bottom tab bar.
 */
export const PHONE_NAV_QUERY = "(max-width: 639.98px)"

/**
 * Reports whether a CSS media query currently matches, and re-renders when it
 * changes.
 *
 * The server snapshot is `false`, so the wide representation is rendered
 * during server rendering and the client swaps to the compact one immediately
 * after hydration.
 *
 * @param query - A CSS media query string, for example `"(max-width: 767.98px)"`
 * @returns `true` while the query matches the current viewport
 */
export function useMediaQuery(query: string) {
  const subscribe = React.useCallback(
    (onStoreChange: () => void) => {
      const mediaQueryList = window.matchMedia(query)
      mediaQueryList.addEventListener("change", onStoreChange)
      return () => mediaQueryList.removeEventListener("change", onStoreChange)
    },
    [query]
  )

  return React.useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false
  )
}

/** Compare the available content width (after sidebars and padding) with the table. */
export function useListLayout(tableWidth: number) {
  const phone = useMediaQuery(PHONE_LIST_QUERY)
  const [narrow, setNarrow] = React.useState(false)
  const containerRef = React.useCallback((element: HTMLDivElement | null) => {
    if (!element || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) {
        setNarrow(entry.contentRect.width < tableWidth)
      }
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [tableWidth])

  return { containerRef, showCards: phone || narrow }
}
