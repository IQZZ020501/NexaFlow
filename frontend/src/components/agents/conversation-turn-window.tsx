"use client"

import { useEffect, useRef, useState, type ReactNode } from "react"

export function ConversationTurnWindow({
  enabled,
  children,
}: {
  enabled: boolean
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(true)
  const [height, setHeight] = useState(0)

  useEffect(() => {
    const element = ref.current
    if (!enabled || !element || typeof IntersectionObserver === "undefined") return
    const scrollRoot = element.closest<HTMLElement>("[data-conversation-scroll]")
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return
        if (entry.isIntersecting) {
          setVisible(true)
        } else if (!element.contains(document.activeElement)) {
          setHeight(entry.boundingClientRect.height)
          setVisible(false)
        }
      },
      { root: scrollRoot, rootMargin: "700px 0px" },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [enabled])

  return (
    <div ref={ref} style={enabled && !visible ? { height } : undefined}>
      {(!enabled || visible) && children}
    </div>
  )
}
