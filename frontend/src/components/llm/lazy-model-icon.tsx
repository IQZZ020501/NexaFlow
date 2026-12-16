"use client"

import { Suspense } from "react"

import { ModelBrandIcon } from "./model-icons"

export type LazyModelIconProps = {
  model?: string
  size?: number
  type?: "color"
  className?: string
}

/** Keep the label in place while the matching brand's SVG loads. */
export function LazyModelIcon({
  model = "",
  size = 12,
  className,
}: LazyModelIconProps) {
  return (
    <span
      aria-hidden="true"
      className={className}
      style={{ display: "inline-flex", width: size, height: size }}
    >
      <Suspense fallback={null}>
        <ModelBrandIcon model={model} size={size} />
      </Suspense>
    </span>
  )
}
