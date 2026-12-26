/* @jsxImportSource react */
import { afterEach, describe, expect, test } from "bun:test"
import { act, cleanup, render } from "@testing-library/react"
import * as React from "react"
import { renderToString } from "react-dom/server"

import { loadDictionary, translate, zhHans } from "@/i18n"
import { speakBrowserText, workflowSpeechText } from "@/lib/browser-tts"
import { formatUserIdentity } from "@/lib/display"
import { authorizeEmbed } from "@/lib/embed-login"
import { getErrorMessage } from "@/lib/errors"
import { fileIconName } from "@/lib/file-icons"
import { isSafeNavigationUrl } from "@/lib/safe-url"
import { createStreamEventBatcher } from "@/lib/stream-batcher"
import { navigateTabs } from "@/lib/tab-navigation"
import {
  executionWaitSummary,
  toolDisplayDescription,
  toolDisplayName,
  toolSourceDisplayName,
  withArtifactDownloadLinks,
} from "@/lib/tool-display"
import { useInfiniteScroll } from "@/lib/use-infinite-scroll"
import { useMediaQuery } from "@/lib/use-media-query"
import {
  readVisualViewportMetrics,
  useVisualViewportShellStyle,
} from "@/lib/visual-viewport"

const t = (key: keyof typeof zhHans, values?: Record<string, string | number>) =>
  translate(zhHans, key, values)

afterEach(() => {
  cleanup()
})

describe("next.config.ts development branch coverage", () => {
  test("computes allowedDevOrigins and dev rewrites when NODE_ENV=development", async () => {
    const prevEnv = process.env.NODE_ENV
    ;(process.env as Record<string, string | undefined>).NODE_ENV = "development"
    try {
      const devSpecifier = "../next.config.ts?cov-dev=1"
      const mod = (await import(devSpecifier)) as {
        default: {
          allowedDevOrigins?: string[]
          rewrites?: () => Promise<unknown>
        }
      }
      const cfg = mod.default
      expect(Array.isArray(cfg.allowedDevOrigins)).toBe(true)
      expect(cfg.allowedDevOrigins).toContain("127.0.0.1")
      const rewrites = await cfg.rewrites?.()
      expect(Array.isArray(rewrites)).toBe(true)
      const list = rewrites as Array<{ source: string; destination: string }>
      expect(list.some((r) => r.source === "/docs")).toBe(true)
      expect(list.some((r) => r.source === "/openapi.json")).toBe(true)
    } finally {
      ;(process.env as Record<string, string | undefined>).NODE_ENV = prevEnv
    }
  })
})

describe("visual-viewport.ts coverage", () => {
  test("readVisualViewportMetrics and useVisualViewportShellStyle respond to resize/scroll and restore overflow", () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(
      window,
      "visualViewport"
    )
    const listeners = new Map<string, Set<() => void>>()
    const fakeViewport = {
      height: 500,
      offsetTop: 120,
      addEventListener(type: string, fn: () => void) {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type)?.add(fn)
      },
      removeEventListener(type: string, fn: () => void) {
        listeners.get(type)?.delete(fn)
      },
    }

    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      value: fakeViewport,
    })

    try {
      expect(readVisualViewportMetrics()).toEqual({ height: 500, offsetTop: 120 })
      fakeViewport.height = 0
      expect(readVisualViewportMetrics()).toBeNull()
      fakeViewport.height = 600
      fakeViewport.offsetTop = -10
      expect(readVisualViewportMetrics()).toEqual({ height: 600, offsetTop: 0 })

      document.documentElement.style.overflow = "auto"
      document.body.style.overflow = "scroll"

      function Harness() {
        const style = useVisualViewportShellStyle()
        return (
          <div data-testid="box" style={style}>
            {style ? `${style.height}:${style.top}` : "none"}
          </div>
        )
      }

      const { getByTestId, unmount } = render(<Harness />)
      expect(getByTestId("box").textContent).toBe("600:0")
      expect(document.documentElement.style.overflow).toBe("hidden")
      expect(document.body.style.overflow).toBe("hidden")

      // Trigger resize with identical metrics (returns current)
      act(() => {
        listeners.get("resize")?.forEach((fn) => fn())
      })
      expect(getByTestId("box").textContent).toBe("600:0")

      // Trigger scroll with changed metrics
      fakeViewport.height = 420
      fakeViewport.offsetTop = 80
      act(() => {
        listeners.get("scroll")?.forEach((fn) => fn())
      })
      expect(getByTestId("box").textContent).toBe("420:80")

      unmount()
      expect(document.documentElement.style.overflow).toBe("auto")
      expect(document.body.style.overflow).toBe("scroll")
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(window, "visualViewport", originalDescriptor)
      } else {
        Object.defineProperty(window, "visualViewport", {
          configurable: true,
          value: undefined,
        })
      }
    }
  })
})

describe("tab-navigation.ts coverage", () => {
  test("navigates horizontal and vertical tabs with Home, End, Arrows, Space on link, and ignores modifiers", () => {
    const clicked: string[] = []
    const container = document.createElement("div")
    container.setAttribute("role", "tablist")
    const t1 = document.createElement("button")
    t1.setAttribute("role", "tab")
    t1.addEventListener("click", () => clicked.push("t1"))
    const t2 = document.createElement("a")
    t2.setAttribute("role", "tab")
    t2.addEventListener("click", () => clicked.push("t2"))
    const t3 = document.createElement("button")
    t3.setAttribute("role", "tab")
    t3.addEventListener("click", () => clicked.push("t3"))
    container.append(t1, t2, t3)
    document.body.appendChild(container)

    const makeEvent = (
      target: EventTarget,
      key: string,
      opts: Partial<React.KeyboardEvent<HTMLElement>> = {}
    ) => {
      let prevented = false
      return {
        currentTarget: container,
        target,
        key,
        defaultPrevented: false,
        ctrlKey: false,
        altKey: false,
        metaKey: false,
        shiftKey: false,
        preventDefault: () => {
          prevented = true
        },
        get prevented() {
          return prevented
        },
        ...opts,
      } as unknown as React.KeyboardEvent<HTMLElement> & { prevented: boolean }
    }

    // Modifier ignored
    navigateTabs(makeEvent(t1, "ArrowRight", { ctrlKey: true }))
    // Non-tab target ignored
    navigateTabs(makeEvent(container, "ArrowRight"))
    // Unhandled key ignored
    navigateTabs(makeEvent(t1, "Enter"))
    // Space on button ignored
    navigateTabs(makeEvent(t1, " "))
    expect(clicked).toEqual([])

    // Horizontal arrows, Home, End, Space on anchor
    navigateTabs(makeEvent(t1, "ArrowRight"))
    navigateTabs(makeEvent(t2, "ArrowLeft"))
    navigateTabs(makeEvent(t1, "End"))
    navigateTabs(makeEvent(t3, "Home"))
    navigateTabs(makeEvent(t2, " "))
    expect(clicked).toEqual(["t2", "t1", "t3", "t1", "t2"])

    // Vertical orientation
    container.setAttribute("aria-orientation", "vertical")
    clicked.length = 0
    navigateTabs(makeEvent(t1, "ArrowDown"))
    navigateTabs(makeEvent(t2, "ArrowUp"))
    expect(clicked).toEqual(["t2", "t1"])

    container.remove()
  })
})

describe("tool-display.ts coverage", () => {
  test("executionWaitSummary, toolDisplayName/Description/Source, and linkAgentArtifacts preview replacement", () => {
    expect(executionWaitSummary({ resource_wait: { reason: "workspace_quota" } }, t)).toBeTruthy()
    expect(executionWaitSummary({ resource_wait: { reason: "consumer_quota" } }, t)).toBeTruthy()
    expect(executionWaitSummary({ resource_wait: { reason: "environment_cleanup" } }, t)).toBeTruthy()
    expect(executionWaitSummary({ resource_wait: { reason: "environment_owned" } }, t)).toBeTruthy()
    expect(executionWaitSummary({}, t)).toBeTruthy()

    expect(
      toolDisplayName(
        {
          kind: "builtin",
          function_name: "web_search",
          display_name: "Web",
          description: "",
        },
        t
      )
    ).toBe(t("联网搜索"))

    expect(
      toolDisplayDescription(
        {
          function_name: "skill_creator",
          display_name: "Skill Creator",
          description: "",
        },
        t
      )
    ).toBeTruthy()
    expect(
      toolDisplayDescription(
        {
          function_name: "generate_image",
          display_name: "Generate Image",
          description: "",
        },
        t
      )
    ).toBeTruthy()
    expect(
      toolDisplayDescription(
        {
          function_name: "custom_fn",
          display_name: "Custom",
          description: "desc",
        },
        t
      )
    ).toBe("desc")

    expect(
      toolSourceDisplayName({ kind: "integration", name: "feishu" }, t)
    ).toBeTruthy()

    // Preview URL line removal (matching & non-matching) and sourcePreviewUrl replacement
    const uuid = "12345678-1234-4123-8123-1234567890ab"
    const linked = withArtifactDownloadLinks(
      "https://example.com/api/v1/artifacts/other/preview\n![img](/api/v1/artifacts/tok1/preview)\nhttps://example.com/api/v1/artifacts/tok1/preview",
      [
        {
          tool_name: "generate_image",
          status: "succeeded",
          output: {
            artifact_id: uuid,
            filename: "pic.png",
            download_url: "/api/v1/artifacts/tok1",
            preview_url: "/api/v1/artifacts/tok1/preview",
          },
        },
      ]
    )
    expect(linked).toContain(`/api/v1/artifacts/${uuid}`)
  })
})

describe("errors.ts coverage", () => {
  test("translates speech provider code, model test details/status, and pydantic validation patterns", () => {
    expect(
      getErrorMessage(
        new Error("Speech provider rejected the request (code 40100)."),
        t
      )
    ).toContain("40100")

    expect(
      getErrorMessage(
        new Error("Model test failed with provider status 502."),
        t
      )
    ).toContain("502")

    expect(
      getErrorMessage(
        new Error("Model test request failed: provider rejected the request."),
        t
      )
    ).toBeTruthy()

    expect(
      getErrorMessage(new Error("String should have at most 10 characters"), t)
    ).toContain("10")

    expect(
      getErrorMessage(new Error("Input should be less than or equal to 5"), t)
    ).toContain("5")
    expect(
      getErrorMessage(new Error("Input should be greater than 0"), t)
    ).toContain("0")
    expect(
      getErrorMessage(new Error("Input should be less than 100"), t)
    ).toContain("100")
    expect(
      getErrorMessage(new Error("Input should be a valid integer"), t)
    ).toBe(t("请输入有效的整数"))
    expect(
      getErrorMessage(new Error("Input should be a valid number"), t)
    ).toBe(t("请输入有效的数字"))
    expect(
      getErrorMessage(new Error("Input should be a valid string"), t)
    ).toBe(t("请输入有效的文本"))
    expect(
      getErrorMessage(new Error("Input should be a valid boolean"), t)
    ).toBe(t("请选择有效的开关值"))
    expect(
      getErrorMessage(new Error("Input should be a valid dictionary"), t)
    ).toBe(t("输入参数无效，请检查后重试"))
  })
})

describe("browser-tts.ts, file-icons.ts, stream-batcher.ts, embed-login.ts, i18n, hooks, safe-url, display", () => {
  test("browser-tts handles object answer and speechSynthesis", () => {
    expect(workflowSpeechText({ answer: { answer: "nested" } })).toBe("nested")

    const spoken: Array<{ text: string; lang: string }> = []
    let cancelled = false
    const origSynth = window.speechSynthesis
    const origUtterance = window.SpeechSynthesisUtterance
    class FakeUtterance {
      text: string
      lang = ""
      constructor(text: string) {
        this.text = text
      }
    }
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: {
        cancel: () => {
          cancelled = true
        },
        speak: (u: { text: string; lang: string }) => {
          spoken.push(u)
        },
      },
    })
    Object.defineProperty(window, "SpeechSynthesisUtterance", {
      configurable: true,
      value: FakeUtterance,
    })
    try {
      expect(speakBrowserText("   ", "en")).toBeUndefined()
      const u = speakBrowserText("hello", "en")
      expect(cancelled).toBe(true)
      expect(u?.lang).toBe("en-US")
      expect(spoken).toHaveLength(1)
    } finally {
      Object.defineProperty(window, "speechSynthesis", {
        configurable: true,
        value: origSynth,
      })
      Object.defineProperty(window, "SpeechSynthesisUtterance", {
        configurable: true,
        value: origUtterance,
      })
    }
  })

  test("file-icons media type fallbacks", () => {
    expect(fileIconName("unknown", { contentType: "image/x-custom" })).toBe("image")
    expect(fileIconName("unknown", { contentType: "audio/x-custom" })).toBe("audio")
    expect(fileIconName("unknown", { contentType: "video/x-custom" })).toBe("video")
    expect(fileIconName("unknown", { contentType: "model/gltf+json" })).toBe("model")
    expect(fileIconName("unknown", { contentType: "text/x-custom" })).toBe("text")
    expect(fileIconName("unknown", { contentType: "application/x-unknown" })).toBe("file")
  })

  test("stream-batcher falls back to queueMicrotask when requestAnimationFrame is absent", async () => {
    const origRaf = globalThis.requestAnimationFrame
    const origCancel = globalThis.cancelAnimationFrame
    ;(globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = undefined
    ;(globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame = undefined
    try {
      const flushed: string[][] = []
      const batcher = createStreamEventBatcher<string>(
        (e) => e.startsWith("d:"),
        (events) => flushed.push(events)
      )
      batcher.push("d:1")
      batcher.push("d:2")
      await Promise.resolve()
      expect(flushed).toEqual([["d:1", "d:2"]])

      // Cancel before microtask runs
      batcher.push("d:3")
      batcher.cancel()
      await Promise.resolve()
      expect(flushed).toEqual([["d:1", "d:2"]])
    } finally {
      globalThis.requestAnimationFrame = origRaf
      globalThis.cancelAnimationFrame = origCancel
    }
  })

  test("embed-login rejects on access denied message and popup closed timeout", async () => {
    const happyDom = (window as unknown as { happyDOM?: { setURL: (u: string) => void } }).happyDOM
    happyDom?.setURL("https://app.test/")
    const origOpen = window.open
    const origSetInterval = window.setInterval
    const origClearInterval = window.clearInterval
    let intervalCb: (() => void) | null = null
    const popup = { closed: false, close: () => undefined } as unknown as Window

    window.open = (() => popup) as typeof window.open
    window.setInterval = ((cb: () => void) => {
      intervalCb = cb
      return 99 as unknown as ReturnType<typeof window.setInterval>
    }) as typeof window.setInterval
    window.clearInterval = (() => {
      intervalCb = null
    }) as typeof window.clearInterval

    try {
      // Denied response (lines 36-37)
      const p1 = authorizeEmbed("app-1", "https://host.test")
      window.dispatchEvent(
        new MessageEvent("message", {
          source: popup,
          origin: window.location.origin,
          data: {
            type: "nexaflow:embed-login",
            applicationId: "app-1",
            status: 403,
            session: null,
          },
        })
      )
      await expect(p1).rejects.toThrow("Access denied.")

      // Popup closed interval check (lines 42-44)
      ;(popup as { closed: boolean }).closed = true
      const p2 = authorizeEmbed("app-2", "https://host.test")
      ;(intervalCb as unknown as () => void)()
      await expect(p2).rejects.toThrow("Login window expired")
    } finally {
      window.open = origOpen
      window.setInterval = origSetInterval
      window.clearInterval = origClearInterval
    }
  })

  test("i18n placeholder preservation and dictionary loading, safe-url, display, useMediaQuery SSR, useInfiniteScroll null ref", async () => {
    const zhHant = await loadDictionary("zh-Hant")
    expect(zhHant).toBeTruthy()
    expect(
      translate(zhHans, "至少输入 {value} 个字符", { other: 1 })
    ).toContain("{value}")

    expect(isSafeNavigationUrl("")).toBe(false)
    expect(formatUserIdentity("Alice", "alice", "fallback")).toBe("Alice · alice")
    expect(formatUserIdentity(null, null, "fallback")).toBe("fallback")

    function MediaHarness() {
      const matches = useMediaQuery("(max-width: 600px)")
      return <span>{String(matches)}</span>
    }
    expect(renderToString(<MediaHarness />)).toContain("false")

    function ScrollHarness() {
      const ref = useInfiniteScroll(() => undefined)
      return <div ref={ref} />
    }
    const { unmount } = render(<ScrollHarness />)
    unmount()
  })
})
