/* @jsxImportSource react */
import { afterEach, describe, expect, mock, test } from "bun:test"
import * as React from "react"

mock.module("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="responsive-container">{children}</div>
  ),
  Tooltip: () => null,
  Legend: () => null,
}))

import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  type ChartConfig,
  ChartContainer,
  ChartLegendContent,
  ChartStyle,
  ChartTooltipContent,
} from "@/components/ui/chart"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { SpeechInputButton } from "@/components/ui/speech-input-button"
import { cleanup, fireEvent, render, renderPage, screen } from "./helpers/dom"

afterEach(() => {
  cleanup()
})

describe("ui/chart.tsx coverage", () => {
  const Icon = () => <svg data-testid="custom-icon" />

  test("ChartStyle handles unsafe id, empty config, unsafe CSS values, and valid theme/color rules", () => {
    const r1 = render(<ChartStyle id="bad id!" config={{ a: { color: "red" } }} />)
    expect(r1.container.innerHTML).toBe("")
    r1.unmount()

    const r2 = render(<ChartStyle id="valid" config={{ a: { label: "A" } }} />)
    expect(r2.container.innerHTML).toBe("")
    r2.unmount()

    const r3 = render(
      <ChartStyle id="valid" config={{ a: { color: "red;url(evil)" } }} />
    )
    expect(r3.container.innerHTML).toBe("")
    r3.unmount()

    const r4 = render(
      <ChartStyle
        id="valid"
        config={{
          themed: { theme: { light: "#111", dark: "#eee" } },
          plain: { color: "#00f" },
        }}
      />
    )
    const style = r4.container.querySelector("style")
    expect(style?.innerHTML).toContain("--color-themed: #111;")
    expect(style?.innerHTML).toContain(".dark [data-chart=valid]")
    r4.unmount()
  })

  test("useChart throws outside ChartContainer", () => {
    const origError = console.error
    console.error = () => undefined
    try {
      expect(() =>
        render(
          <ChartTooltipContent active payload={[]} />
        )
      ).toThrow("useChart must be used within a <ChartContainer />")
    } finally {
      console.error = origError
    }
  })

  test("ChartContainer, ChartTooltipContent, and ChartLegendContent cover all branches", () => {
    const config: ChartConfig = {
      tokens: { label: "Tokens", color: "#2563eb", icon: Icon },
      errors: { label: "Errors", color: "#dc2626" },
      customKey: { label: "Custom Label", color: "#16a34a" },
    }

    const view = render(
      <ChartContainer id="unsafe id!" config={config}>
        <div>
          {/* Inactive tooltip -> null */}
          <ChartTooltipContent
            active={false}
            payload={[{ name: "tokens", dataKey: "tokens", value: 100 }] as never}
          />
          {/* Dot indicator with labelFormatter, custom icon, number value, and type="none" filtered */}
          <ChartTooltipContent
            active
            label="tokens"
            labelFormatter={(v) => `Formatted:${String(v)}`}
            payload={[
              {
                name: "tokens",
                dataKey: "tokens",
                value: 1234,
                color: "#2563eb",
                payload: { fill: "#2563eb" },
              },
              {
                name: "hidden",
                dataKey: "hidden",
                value: 0,
                type: "none",
              },
            ] as never}
          />
          {/* Dashed indicator with single item (nestLabel), string value, nested payload key */}
          <ChartTooltipContent
            active
            indicator="dashed"
            labelKey="customKey"
            nameKey="series"
            payload={[
              {
                name: "errors",
                dataKey: "errors",
                value: "42ms",
                color: "#dc2626",
                payload: { series: "errors", customKey: "customKey" },
              },
            ] as never}
          />
          {/* Line indicator with hideLabel, formatter, and hideIndicator */}
          <ChartTooltipContent
            active
            indicator="line"
            hideLabel
            hideIndicator
            formatter={(val, name) => (
              <span data-testid="fmt">{`${String(name)}=${String(val)}`}</span>
            )}
            payload={[
              { name: "errors", dataKey: "errors", value: 7 },
            ] as never}
          />
          {/* Empty label -> null tooltipLabel */}
          <ChartTooltipContent
            active
            label=""
            payload={[{ name: "errors", dataKey: "errors", value: 5 }] as never}
          />
          {/* Legend empty -> null */}
          <ChartLegendContent payload={[]} />
          {/* Legend top with icon and without icon + type="none" */}
          <ChartLegendContent
            verticalAlign="top"
            payload={[
              { value: "tokens", dataKey: "tokens", color: "#2563eb" },
              { value: "errors", dataKey: "errors", color: "#dc2626" },
              { value: "skip", dataKey: "skip", color: "#000", type: "none" },
            ]}
          />
          {/* Legend bottom with hideIcon and nameKey */}
          <ChartLegendContent
            verticalAlign="bottom"
            hideIcon
            nameKey="dataKey"
            payload={[{ value: "tokens", dataKey: "tokens", color: "#2563eb" }]}
          />
        </div>
      </ChartContainer>
    )

    expect(view.container.querySelector("[data-chart]")?.getAttribute("data-chart")).not.toContain(" ")
    expect(screen.getByText("Formatted:Tokens")).toBeTruthy()
    expect(screen.getByText("1,234")).toBeTruthy()
    expect(screen.getByText("Custom Label")).toBeTruthy()
    expect(screen.getByText("42ms")).toBeTruthy()
    expect(screen.getByTestId("fmt").textContent).toBe("errors=7")
    expect(screen.getAllByTestId("custom-icon").length).toBeGreaterThanOrEqual(2)
  })
})

describe("ui/card.tsx & ui/dropdown-menu.tsx coverage", () => {
  test("renders CardFooter and all Card slots", () => {
    render(
      <Card>
        <CardHeader>
          <CardTitle>Title</CardTitle>
          <CardDescription>Desc</CardDescription>
        </CardHeader>
        <CardContent>Body</CardContent>
        <CardFooter>Footer</CardFooter>
      </Card>
    )
    expect(screen.getByText("Footer").getAttribute("data-slot")).toBe("card-footer")
  })

  test("DropdownMenuContent skips wheel handling when event is already defaultPrevented", async () => {
    render(
      <DropdownMenu open>
        <DropdownMenuTrigger asChild>
          <button type="button">Open</button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          onWheelCapture={(event) => {
            event.preventDefault()
          }}
        >
          <DropdownMenuItem>One</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    )
    const menu = await screen.findByRole("menu")
    fireEvent.wheel(menu, { deltaY: 100 })
    expect(menu).toBeTruthy()
  })
})

describe("ui/speech-input-button.tsx coverage", () => {
  test("handles error codes, constructor throw, and start() NotAllowedError & generic throw", () => {
    const win = window as unknown as Record<string, unknown>
    const origSR = win.SpeechRecognition
    const origWebkitSR = win.webkitSpeechRecognition
    const errors: string[] = []
    let mode: "throwCtor" | "throwNotAllowed" | "throwOther" | "errorEvents" = "throwCtor"
    let lastInstance: {
      onerror?: (e: { error: string }) => void
      onend?: () => void
      abort: () => void
      stop: () => void
      start: () => void
    } | null = null

    class MockSpeechRecognition {
      lang = ""
      continuous = false
      interimResults = false
      maxAlternatives = 1
      onresult: ((e: unknown) => void) | null = null
      onerror: ((e: { error: string }) => void) | null = null
      onend: (() => void) | null = null
      constructor() {
        if (mode === "throwCtor") throw new Error("ctor failed")
        const record = (inst: MockSpeechRecognition) => {
          lastInstance = inst as unknown as typeof lastInstance
        }
        record(this)
      }
      start() {
        if (mode === "throwNotAllowed")
          throw new DOMException("blocked", "NotAllowedError")
        if (mode === "throwOther") throw new Error("start fail")
      }
      stop() {
        this.onend?.()
      }
      abort() {}
    }

    win.SpeechRecognition = MockSpeechRecognition
    win.webkitSpeechRecognition = undefined

    try {
      renderPage(
        <SpeechInputButton
          value=""
          onChange={() => undefined}
          onError={(msg) => errors.push(msg)}
        />
      )
      const btn = screen.getByRole("button", { name: "开始语音输入" })

      // 1. Constructor throws
      mode = "throwCtor"
      fireEvent.click(btn)
      expect(errors.at(-1)).toBe("语音识别失败，请重试。")

      // 2. start() throws NotAllowedError
      mode = "throwNotAllowed"
      fireEvent.click(btn)

      // 3. start() throws generic error
      mode = "throwOther"
      fireEvent.click(btn)
      expect(errors.at(-1)).toBe("语音识别失败，请重试。")

      // 4. onerror for audio-capture, network, no-speech, aborted
      mode = "errorEvents"
      for (const code of ["audio-capture", "network", "no-speech", "aborted"]) {
        fireEvent.click(btn)
        const inst = lastInstance as { onerror?: ((e: { error: string }) => void) | null } | null
        inst?.onerror?.({ error: code })
      }
      expect(errors.some((e) => e.includes("麦克风"))).toBe(true)
      expect(errors.some((e) => e.includes("Chrome"))).toBe(true)
      expect(errors.some((e) => e.includes("未检测到语音"))).toBe(true)
    } finally {
      win.SpeechRecognition = origSR
      win.webkitSpeechRecognition = origWebkitSR
    }
  })
})
