const toolIcons = {
  activate_tools: "tools",
  read_conversation_history: "history",
  read_referenced_conversation: "history",
  ask_user: "question",
  view_image: "images",
  generate_image: "images",
  bash: "terminal",
  network_bash: "terminal",
  install_dependencies: "cube",
  install_skill_dependencies: "cube",
  load_skill: "wrench",
  skill_creator: "wrench",
  read_skill_file: "book",
  run_skill_script: "code",
  read_tool_result: "book",
  create_artifact: "file",
  spawn_agent: "robot",
  wait_agent: "clock",
  send_message: "message",
  followup_task: "followup",
  search: "search",
  web: "globe",
  file: "file",
  skill: "wrench",
} as const

export type ProcessIconName =
  | (typeof toolIcons)[keyof typeof toolIcons]
  | "brain"
  | "chat"
  | "review"
  | "compress"
  | "mcp"

export function processToolIcon(
  functionName: string | null | undefined,
  toolKind: string | undefined,
  iconKey: string | undefined
) {
  // Delegation names such as send_message can also occur on MCP servers.
  if (
    toolKind !== "mcp" &&
    functionName &&
    Object.hasOwn(toolIcons, functionName)
  )
    return toolIcons[functionName as keyof typeof toolIcons]
  if (iconKey && Object.hasOwn(toolIcons, iconKey))
    return toolIcons[iconKey as keyof typeof toolIcons]
  if (!iconKey && toolKind === "mcp") return "mcp"
}

export function ProcessIcon({
  name,
  className = "size-4 shrink-0",
}: {
  name: ProcessIconName
  className?: string
}) {
  return (
    <svg aria-hidden="true" focusable="false" className={className}>
      <use href={`/process-icons.svg#${name}`} />
    </svg>
  )
}
