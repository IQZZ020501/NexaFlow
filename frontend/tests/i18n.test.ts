import { describe, expect, test } from "bun:test"

import { translate } from "./helpers/translations"
import {
  languageOptions,

  type Language,
  type TFunction,
} from "@/i18n"
import { getPages } from "../src/lib/pages"

function tFor(language: Language): TFunction {
  return (key, values) => translate(language, key, values)
}

describe("i18n", () => {
  test("offers the requested languages in order", () => {
    expect(languageOptions.map((option) => option.value)).toEqual([
      "zh-Hans",
      "zh-Hant",
      "en",
    ])
  })

  test("translates interpolated strings", () => {
    expect(
      translate("en", "切换语言，当前为 {language}", { language: "English" })
    ).toBe("Change language, currently English")
    expect(translate("zh-Hans", "分段 {value}", { value: 1 })).toBe("分段 1")
    expect(translate("zh-Hant", "分段 {value}", { value: 1 })).toBe("分段 1")
    expect(translate("en", "分段 {value}", { value: 1 })).toBe("Segment 1")
    expect(translate("zh-Hant", "关键词检索")).toBe("關鍵詞檢索")
    expect(translate("en", "关键词检索")).toBe("Keyword search")
  })

  test("falls back to the source key when a runtime translation is missing", () => {
    const missingKey = "missing {value}" as Parameters<typeof translate>[1]
    expect(translate("en", missingKey, { value: 1 })).toBe("missing 1")
  })

  test("builds localized feature pages", () => {
    expect(
      getPages(tFor("zh-Hans"))
        .slice(0, 2)
        .map((p) => p.label)
    ).toEqual(["应用", "自动化"])
    expect(
      getPages(tFor("zh-Hant"))
        .slice(0, 2)
        .map((p) => p.label)
    ).toEqual(["應用", "自動化"])
    expect(
      getPages(tFor("en"))
        .slice(0, 2)
        .map((p) => p.label)
    ).toEqual(["Apps", "Automations"])
    expect(
      translate("en", "停机恢复跳过 {value} 次过期调度", { value: 3 })
    ).toBe("Skipped 3 missed slots during downtime")
    expect(translate("zh-Hant", "单次定时")).toBe("單次定時")
  })
})
