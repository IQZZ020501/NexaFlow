"use client"

import * as React from "react"
import { usePathname } from "next/navigation"

const barClassName =
  "pointer-events-none fixed inset-x-0 top-0 z-[60] h-0.5 origin-left overflow-hidden rounded-r-full bg-linear-to-r from-primary/15 via-primary/55 to-primary"

/** Shows the current loading stage as a percentage of the viewport width. */
export function TopLoadingBar({ progress = 35 }: { progress?: number }) {
  return (
    <div
      className={`${barClassName} top-loading-bar-pending motion-safe:transition-transform motion-safe:duration-500 motion-safe:ease-out`}
      style={{ transform: `scaleX(${progress / 100})` }}
      aria-hidden="true"
    />
  )
}

/** Plays one completion animation per pathname change, skipping initial load. */
export function TopProgress() {
  const pathname = usePathname()
  const [route, setRoute] = React.useState({ pathname, visible: false })

  if (route.pathname !== pathname) {
    setRoute({ pathname, visible: true })
  }

  if (!route.visible) return null

  return (
    <div
      key={pathname}
      className={`${barClassName} top-loading-bar-route`}
      aria-hidden="true"
      onAnimationEnd={() => setRoute({ pathname, visible: false })}
    />
  )
}
