import type { ToolSummary } from "@/lib/api/tools"

export function isToolUsable(tool: ToolSummary) {
  return (
    tool.can_use &&
    !!tool.current_version_id &&
    tool.status === "active" &&
    tool.availability === "available" &&
    tool.policy_mode !== "disabled"
  )
}

/** Capabilities configured outside the regular Tool catalogs. */
export function isRegularTool(functionName: string) {
  return (
    functionName !== "generate_image" &&
    functionName !== "bash" &&
    functionName !== "network_bash" &&
    functionName !== "install_dependencies" &&
    functionName !== "install_skill_dependencies"
  )
}

export function isRegularAgentTool(tool: ToolSummary) {
  return (
    isRegularTool(tool.function_name) &&
    (tool.kind !== "builtin" ||
      !["skill_creator", "web_search"].includes(tool.function_name))
  )
}
