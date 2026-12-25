import type { TFunction } from "@/i18n"
import type { AgentInteractionConfig } from "@/lib/api/agents"

export const builtinPromptVariables = [
  "current_time",
  "username",
  "workspace",
] as const

export const maxPromptVariables = 12

export function promptVariablesError(
  variables: AgentInteractionConfig["variables"],
  t: TFunction
) {
  const names = new Set<string>(builtinPromptVariables)
  for (const [index, variable] of (variables ?? []).entries()) {
    const invalidName =
      names.has(variable.name) ||
      !/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(variable.name)
    if (invalidName || !variable.value.trim()) {
      return {
        index,
        invalidName,
        invalidValue: !variable.value.trim(),
        message: t(
          "请填写变量值。变量名以英文字母开头，仅含字母、数字和下划线，且不能重名。"
        ),
      }
    }
    names.add(variable.name)
  }
  return null
}
