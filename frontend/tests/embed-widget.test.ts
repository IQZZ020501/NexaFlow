import { afterEach, beforeEach, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import {
  defaultEmbedAppearance,
  embedSnippet,
} from "@/components/agents/embed-snippet"
import { embedForeground } from "@/lib/embed-color"

const launcher = readFileSync(
  new URL("../public/embed.js", import.meta.url),
  "utf8"
)
const { happyDOM } = window as unknown as {
  happyDOM: {
    setURL: (url: string) => void
    settings: {
      navigation: { disableChildFrameNavigation: boolean }
      disableJavaScriptFileLoading: boolean
      handleDisabledFileLoadingAsSuccess: boolean
    }
  }
}

beforeEach(() => {
  happyDOM.settings.navigation.disableChildFrameNavigation = true
  happyDOM.settings.disableJavaScriptFileLoading = true
  happyDOM.settings.handleDisabledFileLoadingAsSuccess = true
  happyDOM.setURL("https://host.example/guide")
})
afterEach(() => {
  document.body.replaceChildren()
})

function runScript(script: HTMLScriptElement | null, fetch?: unknown) {
  Object.defineProperty(document, "currentScript", {
    value: script,
    configurable: true,
  })
  try {
    runInNewContext(launcher, { document, URL, fetch })
  } finally {
    Reflect.deleteProperty(document, "currentScript")
  }
}

function foregroundCss(color: string) {
  const element = document.createElement("span")
  element.style.color = embedForeground(color)
  return element.style.color
}

test("the copied script creates a lazy, isolated, reusable frame on the app origin", () => {
  const title = 'A "name" <test> & co.'
  const color = "#fade00"
  const template = document.createElement("template")
  template.innerHTML = embedSnippet(
    "https://app.example:8443",
    "app-1",
    title,
    {
      ...defaultEmbedAppearance,
      mode: "widget",
      theme: "dark",
      color,
      width: 520,
      height: 710,
      position: "bottom-left",
    }
  )
  runScript(template.content.querySelector("script"))
  const host = document.body.firstElementChild as HTMLElement
  expect(host.style.position).toBe("fixed")
  expect(host.style.left).toContain("16px")
  const root = host.shadowRoot!
  const button = root.querySelector("button")!
  expect(document.querySelector("button")).toBeNull()
  expect(button.getAttribute("aria-label")).toBe(title)
  expect(button.style.color).toBe(foregroundCss(color))
  expect(button.getAttribute("aria-expanded")).toBe("false")
  expect(root.querySelector("iframe")).toBeNull()

  button.click()
  const frame = root.querySelector("iframe")!
  expect(button.getAttribute("aria-expanded")).toBe("true")
  expect(button.getAttribute("aria-controls")).toBe(frame.id)
  expect(frame.title).toBe(title)
  expect(frame.src).toBe(
    "https://app.example:8443/embed/app-1?theme=dark&color=%23fade00"
  )
  expect(frame.getAttribute("referrerpolicy")).toBe("origin")
  expect(frame.style.width).toBe("520px")
  expect(frame.style.height).toBe("710px")
  expect(frame.style.maxWidth).toContain("100vw")
  expect(frame.style.maxHeight).toContain("100dvh")
  expect(frame.hidden).toBe(false)
  button.click()
  expect(frame.hidden).toBe(true)
  expect(button.getAttribute("aria-expanded")).toBe("false")
  button.click()
  expect(root.querySelector("iframe")).toBe(frame)
  expect(frame.hidden).toBe(false)
  button.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))
  expect(frame.hidden).toBe(true)
})

test("Agent widget loads only approved presentation without cookies or opening a session", async () => {
  const script = document.createElement("script")
  script.src = "https://app.example/embed.js"
  Object.assign(script.dataset, { agentId: "app-1", appearance: "agent" })
  const requests: string[] = []
  runScript(script, async (url: URL, options: RequestInit) => {
    requests.push(url.href)
    expect(options.credentials).toBe("omit")
    expect(options.redirect).toBe("error")
    return { ok: true, json: () => ({ primary_color: "#ffa000" }) }
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  const root = document.body.firstElementChild!.shadowRoot!
  const button = root.querySelector("button")!
  expect(requests).toEqual(["https://app.example/api/v1/embed/app-1/launcher"])
  expect(button.style.color).toBe(foregroundCss("#ffa000"))
  expect(root.querySelector("iframe")).toBeNull()
  button.click()
  expect(root.querySelector("iframe")!.src).toBe("https://app.example/embed/app-1?theme=auto")
})

test("invalid presentation options use safe defaults", () => {
  const script = document.createElement("script")
  script.src = "https://app.example/embed.js"
  Object.assign(script.dataset, {
    agentId: "workflow-1",
    color: "red",
    theme: "unknown",
    width: "999",
    height: "bad",
    position: "other",
  })
  runScript(script)
  const host = document.body.firstElementChild as HTMLElement
  expect(host.style.right).toContain("16px")
  const button = host.shadowRoot!.querySelector("button")!
  expect(button.style.color).toBe(foregroundCss("#2563eb"))
  button.click()
  const frame = host.shadowRoot!.querySelector("iframe")!
  expect(frame.src).toBe(
    "https://app.example/embed/workflow-1?theme=auto&color=%232563eb"
  )
  expect(frame.style.width).toBe("380px")
  expect(frame.style.height).toBe("600px")
})

test("ignores scripts with no app or a malformed app id", () => {
  runScript(null)
  const script = document.createElement("script")
  script.src = "https://app.example/embed.js"
  runScript(script)
  script.dataset.agentId = "../chat/id"
  runScript(script)
  expect(document.body.childElementCount).toBe(0)
})
