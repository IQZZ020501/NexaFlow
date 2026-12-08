export type Language = "zh-Hans" | "zh-Hant" | "en"

export const DEFAULT_LANGUAGE: Language = "zh-Hans"
export const LANGUAGE_STORAGE_KEY = "nexaflow.language"

export const languageOptions: Array<{
  value: Language
  label: string
  shortLabel: string
}> = [
  { value: "zh-Hans", label: "简体中文", shortLabel: "简体" },
  { value: "zh-Hant", label: "繁體中文", shortLabel: "繁體" },
  { value: "en", label: "English", shortLabel: "EN" },
]

import { zhHans } from "./zh-hans"
import type { TranslationKey } from "./zh-hans"

export type Dictionary = Record<TranslationKey, string>

const translations: Partial<Record<Language, Promise<Dictionary>>> = {}

export function loadDictionary(language: Language): Promise<Dictionary> {
  if (language === DEFAULT_LANGUAGE) return Promise.resolve(zhHans)
  return (translations[language] ??= (
    language === "en"
      ? import("./en").then((module) => module.en)
      : import("./zh-hant").then((module) => module.zhHant)
  ).catch((error: unknown) => {
    delete translations[language]
    throw error
  }))
}

export const languageLocales: Record<Language, string> = {
  "zh-Hans": "zh-CN",
  "zh-Hant": "zh-TW",
  en: "en-US",
}

/**
 * Determines whether a value is a supported language identifier.
 *
 * @param value - The value to check
 * @returns `true` if the value identifies a supported language, `false` otherwise
 */
export function isLanguage(value: string | null): value is Language {
  return languageOptions.some((option) => option.value === value)
}

/**
 * Resolves a translation message and replaces its named placeholders.
 *
 * @param values - Values used to replace `{name}`-style placeholders; unmatched placeholders are preserved.
 * @returns The translated message, falling back to Simplified Chinese or the translation key when necessary.
 */
export function translate(
  dictionary: Dictionary,
  key: TranslationKey,
  values?: Record<string, string | number>
) {
  const message = dictionary[key] ?? zhHans[key] ?? key

  if (!values) {
    return message
  }

  return message.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(values, name)
      ? String(values[name])
      : match
  )
}

export type { TranslationKey, TFunction } from "./zh-hans"
export { zhHans }
