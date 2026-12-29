export type EmbedAppearance = {
  mode: "iframe" | "widget"
  theme: "auto" | "light" | "dark"
  color: string
  position: "bottom-right" | "bottom-left"
  width: number
  height: number
}

export const defaultEmbedAppearance: EmbedAppearance = {
  mode: "iframe",
  theme: "auto",
  color: "#2563eb",
  position: "bottom-right",
  width: 380,
  height: 600,
}

function escapeAttribute(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
}

export function embedSnippet(
  origin: string,
  agentId: string,
  name: string,
  appearance: EmbedAppearance,
  useAgentAppearance = false
) {
  const { mode, theme, color, position, width, height } = appearance
  const title = escapeAttribute(name)
  if (mode === "iframe") {
    const url = new URL(`/embed/${encodeURIComponent(agentId)}`, origin)
    url.searchParams.set("theme", theme)
    if (!useAgentAppearance) url.searchParams.set("color", color)
    return `<iframe
  title="${title}"
  src="${escapeAttribute(url.href)}"
  width="100%"
  height="${height}"
  style="border:0;border-radius:12px"
  referrerpolicy="origin"
></iframe>`
  }
  return `<script
  src="${escapeAttribute(new URL("/embed.js", origin).href)}"
  data-agent-id="${escapeAttribute(agentId)}"
  data-title="${title}"
  data-theme="${theme}"
  ${useAgentAppearance ? 'data-appearance="agent"' : `data-color="${color}"`}
  data-position="${position}"
  data-width="${width}"
  data-height="${height}"
  defer
></script>`
}
