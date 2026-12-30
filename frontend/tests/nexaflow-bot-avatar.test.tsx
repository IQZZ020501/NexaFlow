/* @jsxImportSource react */
import { afterEach, describe, expect, test } from "bun:test"

import {
  NEXAFLOW_BOT_BODY_PATH,
  NexaFlowBotAvatar,
  resolveBotPalette,
  type NexaFlowBotState,
} from "@/components/agents/nexaflow-bot-avatar"
import { cleanup, fireEvent, render } from "./helpers/dom"

afterEach(() => {
  cleanup()
})

describe("NexaFlowBotAvatar", () => {
  test("renders theme-adaptive pure SVG silhouette with upright idle eyes by default", () => {
    const { container } = render(<NexaFlowBotAvatar animated={false} />)
    const svg = container.querySelector('[data-slot="nexaflow-bot-avatar"]')
    const body = container.querySelector('[data-slot="nexaflow-bot-body"]')
    const facePaths = container.querySelectorAll(
      '[data-slot="nexaflow-bot-face"] path'
    )

    expect(svg).toBeTruthy()
    expect(svg?.getAttribute("aria-hidden")).toBe("true")
    expect(svg?.getAttribute("data-state")).toBe("idle")
    expect(svg?.getAttribute("viewBox")).toBe("0 0 240 240")
    expect(body?.getAttribute("d")).toBe(NEXAFLOW_BOT_BODY_PATH)
    expect(body?.getAttribute("fill")).toBe("currentColor")
    expect(body?.getAttribute("class")).toContain("dark:text-white")

    // Two visible capsule eye strokes rendered synchronously on initial frame
    expect(facePaths[0]?.getAttribute("d")).toMatch(/^M/)
    expect(facePaths[1]?.getAttribute("d")).toMatch(/^M/)
    expect(Number(facePaths[0]?.getAttribute("stroke-width"))).toBeGreaterThan(
      15
    )
  })

  test("renders distinct SVG primitives for every NexaFlow expression state", () => {
    const states: NexaFlowBotState[] = [
      "idle",
      "listening",
      "thinking",
      "working",
      "speaking",
      "done",
      "sleeping",
    ]

    for (const state of states) {
      cleanup()
      const { container } = render(
        <NexaFlowBotAvatar state={state} size={96} animated={false} />
      )
      const svg = container.querySelector('[data-slot="nexaflow-bot-avatar"]')
      expect(svg?.getAttribute("data-state")).toBe(state)

      const circles = Array.from(
        container.querySelectorAll('[data-slot="nexaflow-bot-face"] circle')
      )
      const facePaths = Array.from(
        container.querySelectorAll('[data-slot="nexaflow-bot-face"] path')
      )

      if (state === "thinking") {
        // Three undulating flow nodes
        expect(circles.every((c) => Number(c.getAttribute("r")) > 0)).toBe(true)
      } else if (state === "working") {
        // Two filled half-lidded focus eyes (f1, f2)
        expect(facePaths[2]?.getAttribute("d")).toContain("Z")
        expect(facePaths[3]?.getAttribute("d")).toContain("Z")
      } else if (state === "speaking") {
        // Continuous morphed S-wave polyline
        expect(
          facePaths[0]?.getAttribute("d")?.split("L").length
        ).toBeGreaterThan(10)
        expect(
          facePaths[1]?.getAttribute("d")?.split("L").length
        ).toBeGreaterThan(10)
      } else if (state === "done") {
        // Playful chevron wink + visible spark
        expect(facePaths[1]?.getAttribute("d")).toContain("Q")
        const spark = container.querySelector(
          '[data-slot="nexaflow-bot-fx"] path'
        )
        expect(Number(spark?.getAttribute("opacity"))).toBeGreaterThan(0)
      } else if (state === "sleeping") {
        // Horizontal resting slits
        expect(facePaths[0]?.getAttribute("d")).toContain("L")
        expect(facePaths[1]?.getAttribute("d")).toContain("L")
      }
    }
  })

  test("supports accessible label, optional ground shadow, and interactive cursor handlers", () => {
    const { container } = render(
      <NexaFlowBotAvatar
        label="NexaFlow 小伴"
        size={120}
        shadow
        interactive
        animated={false}
      />
    )
    const svg = container.querySelector(
      '[data-slot="nexaflow-bot-avatar"]'
    ) as SVGSVGElement
    expect(svg.getAttribute("role")).toBe("img")
    expect(svg.getAttribute("aria-label")).toBe("NexaFlow 小伴")
    expect(svg.getAttribute("aria-hidden")).toBeNull()
    expect(svg.getAttribute("viewBox")).toBe("0 0 240 248")
    expect(container.querySelector("ellipse")).toBeTruthy()
    expect(svg.getAttribute("class")).toContain("cursor-pointer")

    // Pointer interactions should never throw
    fireEvent.pointerEnter(svg)
    fireEvent.pointerMove(svg, { clientX: 40, clientY: 60 })
    fireEvent.pointerDown(svg)
    fireEvent.pointerLeave(svg)
  })

  test("resolves pure white borderless palette and automatic hex contrast", () => {
    const whiteLarge = resolveBotPalette("white", 0)
    expect(whiteLarge.body).toBe("#ffffff")
    expect(whiteLarge.eye).toBe("#111216")
    expect(whiteLarge.whiteShadowClassName).toContain("drop-shadow")

    const darkCustom = resolveBotPalette("#1d4ed8", 0)
    expect(darkCustom.body).toBe("#1d4ed8")
    expect(darkCustom.eye).toBe("#ffffff")

    const lightCustom = resolveBotPalette("#fef08a", 0)
    expect(lightCustom.body).toBe("#fef08a")
    expect(lightCustom.eye).toBe("#111216")
  })
})
