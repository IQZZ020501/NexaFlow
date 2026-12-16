"use client"

import * as React from "react"
import { usePathname } from "next/navigation"

const PrimaryNavigationContext = React.createContext<(href: string) => void>(
  () => undefined
)

export function usePrimaryNavigation() {
  return React.useContext(PrimaryNavigationContext)
}

type Destination = { pathname: string; top: number }

/** The loading placeholder is often shorter than the saved scroll position. */
function restoreScroll(top: number) {
  const canRestore = () =>
    document.documentElement.scrollHeight - window.innerHeight >= top
  const scroll = () => window.scrollTo({ top, behavior: "instant" })
  if (!top || canRestore()) {
    scroll()
    return
  }

  // Card grids can overflow their fixed-height container without resizing it.
  const observer = new MutationObserver(() => {
    if (canRestore()) {
      scroll()
      stop()
    }
  })
  const controller = new AbortController()
  const timer = window.setTimeout(stop, 5000)
  function stop() {
    observer.disconnect()
    window.clearTimeout(timer)
    controller.abort()
  }
  observer.observe(document.body, { childList: true, subtree: true })
  for (const event of ["wheel", "touchstart", "keydown", "pointerdown"]) {
    window.addEventListener(event, stop, {
      signal: controller.signal,
      passive: true,
    })
  }
  return stop
}

/** Coordinate explicit primary navigation across both workspace layouts. */
export function PrimaryNavigation({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const destination = React.useRef<Destination | null>(null)
  const beginNavigation = React.useCallback((href: string) => {
    const { pathname } = window.location
    if (href === pathname) return
    const history = window.history
    if (window.scrollY > 0 || history.state?.workspaceScroll) {
      history.replaceState(
        {
          ...history.state,
          workspaceScroll: { pathname, top: window.scrollY },
        },
        ""
      )
    }
    destination.current = { pathname: href, top: 0 }
  }, [])

  React.useEffect(() => {
    const restore = (event: PopStateEvent) => {
      const saved = event.state?.workspaceScroll
      destination.current =
        saved?.pathname === window.location.pathname &&
        Number.isFinite(saved.top) &&
        saved.top > 0
          ? saved
          : null
    }
    window.addEventListener("popstate", restore)
    return () => window.removeEventListener("popstate", restore)
  }, [])

  // Wait until the destination commits so the previous page never jumps.
  React.useLayoutEffect(() => {
    const target = destination.current
    destination.current = null
    if (target?.pathname === pathname) return restoreScroll(target.top)
  }, [pathname])

  return (
    <PrimaryNavigationContext.Provider value={beginNavigation}>
      {children}
    </PrimaryNavigationContext.Provider>
  )
}
