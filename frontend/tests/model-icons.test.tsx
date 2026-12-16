/* @jsxImportSource react */
import { afterEach, expect, test } from "bun:test"
import { cleanup, render, waitFor } from "@testing-library/react"

import { LazyModelIcon } from "@/components/llm/lazy-model-icon"
import ProviderBrandIcon from "@/components/llm/provider-brand-icon"

afterEach(cleanup)

test("reserves the model icon size and preserves the first matching brand", async () => {
  const models = [
    "openai/gpt-4o",
    "GEMINI-3.1-FLASH-IMAGE-PREVIEW",
    "gemini-pro",
    "glm-4v",
    "glm-5",
    "qwen3",
    "bge-m3",
    "unlisted",
  ]
  const { container } = render(
    <>
      {models.map((model) => (
        <LazyModelIcon
          key={model}
          model={model}
          size={14}
          type="color"
          className="shrink-0"
        />
      ))}
    </>
  )
  const slots = Array.from(container.children) as HTMLElement[]
  expect(slots).toHaveLength(models.length)
  for (const slot of slots) {
    expect(slot.style.width).toBe("14px")
    expect(slot.style.height).toBe("14px")
    expect(slot.classList.contains("shrink-0")).toBe(true)
    expect(slot.getAttribute("aria-hidden")).toBe("true")
  }
  await waitFor(() =>
    expect(
      slots.map((slot) => slot.querySelector("title")?.textContent)
    ).toEqual([
      "OpenAI",
      "NanoBanana",
      "Gemini",
      "GLM-V",
      "Z.ai",
      "Qwen",
      "BAAI",
      undefined,
    ])
  )
  expect(
    slots.every(
      (slot) => slot.querySelector("svg")?.getAttribute("width") === "14"
    )
  ).toBe(true)
})

test("keeps the provider icon palette and leaves custom providers to their own fallback", () => {
  const { container } = render(
    <>
      <ProviderBrandIcon provider="model_kimi_provider" />
      <ProviderBrandIcon provider="model_deepseek_provider" />
      <ProviderBrandIcon provider="model_custom_provider" />
    </>
  )
  const icons = container.querySelectorAll("svg")
  expect(icons).toHaveLength(2)
  expect(icons[0].getAttribute("class")).toContain("text-[#007aff]")
  expect(icons[1].getAttribute("width")).toBe("24")
  expect(icons[1].querySelector("title")?.textContent).toBe("DeepSeek")
})
