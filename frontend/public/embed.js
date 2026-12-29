// Runs on the embedding site as a classic script. Keep all chat data in the frame.
;(() => {
  const script = document.currentScript
  if (!/^https?:\/\//i.test(script?.src)) return
  const options = script.dataset
  const id = options.agentId
  if (!id || !/^[a-z0-9_-]{1,128}$/i.test(id)) return

  const url = new URL(`/embed/${id}`, script.src)
  const theme = ["dark", "light"].includes(options.theme)
    ? options.theme
    : "auto"
  const useAgentAppearance = options.appearance === "agent" && !options.color
  let color = /^#[0-9a-f]{6}$/i.test(options.color) ? options.color : "#2563eb"
  const title = options.title?.trim() || "NexaFlow"
  const side = options.position === "bottom-left" ? "left" : "right"
  url.searchParams.set("theme", theme)
  if (!useAgentAppearance) url.searchParams.set("color", color)

  function dimension(value, min, max, fallback) {
    const size = Number(value)
    return `${Number.isInteger(size) && size >= min && size <= max ? size : fallback}px`
  }

  // Same sRGB contrast choice as embedForeground in the app.
  function foreground() {
    const [r, g, b] = [1, 3, 5].map((offset) => {
      const value = parseInt(color.slice(offset, offset + 2), 16) / 255
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    })
    const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b
    return (luminance + 0.05) ** 2 > 0.0525 ? "#000000" : "#ffffff"
  }

  function mount() {
    const host = document.createElement("div")
    Object.assign(host.style, {
      all: "initial",
      position: "fixed",
      zIndex: "2147483647",
      bottom: "16px",
      [side]: "16px",
    })
    host.style.bottom = "calc(16px + env(safe-area-inset-bottom, 0px))"
    host.style[side] = `calc(16px + env(safe-area-inset-${side}, 0px))`
    const root = host.attachShadow({ mode: "open" })
    const button = document.createElement("button")
    button.type = "button"
    button.title = title
    button.setAttribute("aria-label", title)
    button.setAttribute("aria-expanded", "false")
    Object.assign(button.style, {
      display: "grid",
      placeItems: "center",
      cursor: "pointer",
      width: "52px",
      height: "52px",
      border: "none",
      borderRadius: "50%",
      boxShadow: "0 3px 16px #0003",
      backgroundColor: color,
      color: foreground(),
    })
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg")
    svg.setAttribute("viewBox", "0 0 24 24")
    svg.setAttribute("width", "24")
    svg.setAttribute("height", "24")
    svg.setAttribute("aria-hidden", "true")
    const icon = document.createElementNS(svg.namespaceURI, "path")
    const bubble = "M21 12a9 9 0 0 1-13 8l-5 1 1-5a9 9 0 1 1 17-4Z"
    icon.setAttribute("fill", "none")
    icon.setAttribute("stroke", "currentColor")
    icon.setAttribute("stroke-width", "2")
    icon.setAttribute("stroke-linecap", "round")
    icon.setAttribute("stroke-linejoin", "round")
    icon.setAttribute("d", bubble)
    svg.append(icon)
    button.append(svg)

    let frame
    let avatar
    function showIcon() {
      const open = frame && !frame.hidden
      icon.setAttribute("d", open ? "M6 6l12 12M6 18 18 6" : bubble)
      if (avatar) button.replaceChildren(open ? svg : avatar)
    }

    if (useAgentAppearance) {
      // Keep the iframe lazy. Only request the origin-approved launcher artwork.
      const endpoint = new URL(`/api/v1/embed/${id}/launcher`, script.src)
      fetch(endpoint, {
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "origin",
      })
        .then((response) => (response.ok ? response.json() : null))
        .then((style) => {
          if (/^#[0-9a-f]{6}$/i.test(style?.primary_color)) {
            color = style.primary_color
            button.style.backgroundColor = color
            button.style.color = foreground()
          }
          if (style?.avatar_data?.startsWith("data:image/webp;base64,")) {
            const image = document.createElement("img")
            image.alt = ""
            Object.assign(image.style, {
              width: "52px",
              height: "52px",
              borderRadius: "50%",
            })
            image.onload = () => {
              avatar = image
              button.style.padding = "0"
              showIcon()
            }
            image.src = style.avatar_data
          }
        })
        .catch(() => {
          // The host may disallow connect-src. Keep the default button usable.
        })
    }

    function toggle() {
      if (!frame) {
        frame = document.createElement("iframe")
        frame.id = "nexaflow-chat"
        frame.title = title
        frame.hidden = true
        frame.setAttribute("referrerpolicy", "origin")
        frame.src = url.href
        Object.assign(frame.style, {
          position: "absolute",
          [side]: "0",
          bottom: "64px",
          border: "none",
          borderRadius: "16px",
          boxShadow: "0 6px 36px #0003",
          width: dimension(options.width, 300, 720, 380),
          height: dimension(options.height, 360, 960, 600),
          maxWidth: "calc(100vw - 32px)",
          maxHeight: "calc(100vh - 96px)",
        })
        frame.style.maxWidth =
          "calc(100vw - 32px - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px))"
        frame.style.maxHeight =
          "calc(100dvh - 96px - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px))"
        button.setAttribute("aria-controls", frame.id)
        root.append(frame)
      }
      frame.hidden = !frame.hidden
      button.setAttribute("aria-expanded", String(!frame.hidden))
      showIcon()
    }
    button.addEventListener("click", toggle)
    button.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && frame && !frame.hidden) toggle()
    })
    root.append(button)
    document.body.append(host)
  }

  if (document.body) mount()
  else document.addEventListener("DOMContentLoaded", mount, { once: true })
})()
