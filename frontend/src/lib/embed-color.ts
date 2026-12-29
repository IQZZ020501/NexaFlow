import type { CSSProperties } from "react"

/** Keep the accent on this chat, without changing the active user palette. */
export function chatAccentStyle(color?: string): CSSProperties | undefined {
  if (!color) return undefined
  return {
    "--primary": color,
    "--primary-foreground": embedForeground(color),
  } as CSSProperties
}

/** Choose the higher-contrast foreground for a six-digit sRGB accent. */
export function embedForeground(color: string) {
  const [r, g, b] = [1, 3, 5].map((offset) => {
    const value = parseInt(color.slice(offset, offset + 2), 16) / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b
  return (luminance + 0.05) ** 2 > 0.0525 ? "#000000" : "#ffffff"
}
