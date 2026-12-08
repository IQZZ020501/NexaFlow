import { translate as formatTranslation, zhHans, type Language, type TranslationKey } from "@/i18n"
import { en } from "@/i18n/en"
import { zhHant } from "@/i18n/zh-hant"

const dictionaries = { "zh-Hans": zhHans, "zh-Hant": zhHant, en }

export function translate(
  language: Language,
  key: TranslationKey,
  values?: Record<string, string | number>,
) {
  return formatTranslation(dictionaries[language], key, values)
}
