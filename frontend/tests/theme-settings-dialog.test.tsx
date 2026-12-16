/* @jsxImportSource react */
import { act } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, test } from "bun:test"

import { ThemeSettingsDialog } from "@/components/app/theme-settings-dialog"
import { ThemeProvider } from "@/contexts/theme-provider"
import { LanguageProvider } from "@/contexts/language-provider"
import type { Language } from "@/i18n"
import { cleanup, fireEvent, render, screen, within } from "./helpers/dom"

afterEach(() => {
  cleanup()
  localStorage.clear()
  document.documentElement.className = ""
  document.documentElement.removeAttribute("style")
  for (const attribute of [
    "palette",
    "font",
    "radius",
    "density",
    "sidebar",
    "layout",
    "content-width",
  ]) {
    document.documentElement.removeAttribute(`data-${attribute}`)
  }
})

async function renderSettings(language: Language = "zh-Hans") {
  await act(async () => {
    render(
      <LanguageProvider defaultLanguage={language}>
        <ThemeProvider defaultTheme="dark">
          <ThemeSettingsDialog open onOpenChange={() => undefined} />
        </ThemeProvider>
      </LanguageProvider>
    )
  })
}

function options(name: string) {
  return within(screen.getByRole("radiogroup", { name }))
}

test("each appearance setting has a single selection and applies immediately", async () => {
  await renderSettings()
  expect(screen.getByRole("dialog", { name: "主题设置" })).toBeTruthy()
  expect(screen.getAllByRole("radiogroup")).toHaveLength(8)
  expect(
    options("主题").getByRole("radio", { checked: true, name: "深色" })
  ).toBeTruthy()

  for (const [group, name] of [
    ["主题", "浅色"],
    ["颜色预设", "Anthropic"],
    ["字体", "衬线"],
    ["圆角", "0.5"],
    ["密度", "宽松"],
    ["侧边栏", "浮动"],
    ["布局", "全屏布局"],
    ["内容宽度", "居中"],
  ]) {
    const controls = options(group)
    const option = controls.getByRole("radio", { name })
    fireEvent.click(option)
    expect(controls.getByRole("radio", { checked: true })).toBe(option)
  }

  const root = document.documentElement
  expect(root.classList.contains("light")).toBe(true)
  expect(root.dataset.palette).toBe("anthropic")
  expect(root.dataset.font).toBe("serif")
  expect(root.dataset.radius).toBe("0.5")
  expect(root.dataset.density).toBe("relaxed")
  expect(root.dataset.sidebar).toBe("floating")
  expect(root.dataset.layout).toBe("full")
  expect(root.dataset.contentWidth).toBe("centered")
})

test("arrow keys change only the focused preference", async () => {
  const user = userEvent.setup()
  await renderSettings()
  const modes = options("主题")
  await user.click(modes.getByRole("radio", { name: "浅色" }))
  await user.keyboard("{ArrowRight}")
  expect(document.activeElement).toBe(
    modes.getByRole("radio", { name: "深色", checked: true })
  )
  expect(localStorage.getItem("theme")).toBe("dark")
  expect(document.documentElement.dataset.palette).toBe("neutral")
})

test("swatches use their own palettes and restoring the default only affects color", async () => {
  localStorage.setItem("palette", "forest")
  localStorage.setItem("font", "serif")
  await renderSettings()

  const colors = options("颜色预设")
  const choices = colors.getAllByRole("radio")
  expect(choices).toHaveLength(10)
  for (const choice of choices) {
    expect(
      choice
        .closest("label")
        ?.querySelector("[data-palette]")
        ?.getAttribute("data-palette")
    ).toBe(choice.getAttribute("value"))
  }
  expect(
    colors.getByRole("radio", { checked: true }).getAttribute("value")
  ).toBe("forest")
  fireEvent.click(screen.getByRole("button", { name: "恢复默认配色" }))
  expect(
    colors.getByRole("radio", { checked: true, name: "默认" })
  ).toBeTruthy()
  expect(localStorage.getItem("palette")).toBe("neutral")
  expect(localStorage.getItem("font")).toBe("serif")
  expect(document.documentElement.classList.contains("dark")).toBe(true)
})

for (const [language, title, presets, simple, reset] of [
  ["zh-Hant", "主題設定", "色彩預設", "簡約", "恢復預設配色"],
  ["en", "Theme settings", "Color presets", "Simple", "Reset palette"],
] as const) {
  test(`localizes the appearance controls in ${language}`, async () => {
    await renderSettings(language)
    await screen.findByRole("dialog", { name: title })
    fireEvent.click(options(presets).getByRole("radio", { name: simple }))
    expect(document.documentElement.dataset.palette).toBe("simple")
    expect(screen.getByRole("button", { name: reset })).toBeTruthy()
  })
}
