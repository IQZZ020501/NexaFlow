/* oxlint-disable nextjs/no-img-element -- tiny local tool icons do not need image optimization */
import type { ComponentType } from "react"
import {
  CalendarDaysIcon,
  CalendarPlusIcon,
  Code2Icon,
  DatabaseIcon,
  FileCodeIcon,
  FilePlus2Icon,
  FileTextIcon,
  GlobeIcon,
  HistoryIcon,
  ImageIcon,
  ListIcon,
  ListTodoIcon,
  MailIcon,
  MessageCircleIcon,
  MessageSquareIcon,
  PackagePlusIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PlugIcon,
  PuzzleIcon,
  SearchIcon,
  SquareTerminalIcon,
  TerminalIcon,
  ToggleRightIcon,
  Trash2Icon,
  VideoIcon,
  WrenchIcon,
} from "lucide-react"

import { KnowledgeIcon } from "@/components/knowledge/knowledge-icon"
import { ProcessIcon, processToolIcon } from "@/components/tools/process-icon"
import { integrationCatalog } from "@/lib/integrations"
import { cn } from "@/lib/utils"

type IconComponent = ComponentType<{ className?: string }>

const BUILTIN_TOOL_ICON_PATHS: Record<string, string> = {
  documents_skill: "/skill-icons/docx.png",
  pdf_skill: "/skill-icons/pdf.png",
  pptx_skill: "/skill-icons/pptx.png",
  spreadsheets_skill: "/skill-icons/excel.png",
}

const TOOL_ICONS = {
  search_knowledge: KnowledgeIcon,
  knowledge_retrieval: KnowledgeIcon,
  activate_tools: ToggleRightIcon,
  read_conversation_history: HistoryIcon,
  read_referenced_conversation: HistoryIcon,
  ask_user: MessageCircleIcon,
  connect_integration: PlugIcon,
  view_image: ImageIcon,
  bash: TerminalIcon,
  network_bash: SquareTerminalIcon,
  install_dependencies: PackagePlusIcon,
  create_automation: CalendarPlusIcon,
  list_automations: ListIcon,
  update_automation: PencilIcon,
  pause_automation: PauseIcon,
  resume_automation: PlayIcon,
  delete_automation: Trash2Icon,
  generate_image: ImageIcon,
  create_artifact: FilePlus2Icon,
  load_skill: PuzzleIcon,
  skill_creator: PuzzleIcon,
  read_skill_file: FileCodeIcon,
  run_skill_script: Code2Icon,
  install_skill_dependencies: PackagePlusIcon,
  read_tool_result: FileTextIcon,
  search: SearchIcon,
  web: GlobeIcon,
  sql: DatabaseIcon,
  email: MailIcon,
  message: MessageSquareIcon,
  calendar: CalendarDaysIcon,
  meeting: VideoIcon,
  task: ListTodoIcon,
  file: FileTextIcon,
  skill: PuzzleIcon,
} satisfies Record<string, IconComponent>

function toolIconKey(functionName: string) {
  const name = functionName.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase()
  if (Object.hasOwn(TOOL_ICONS, name)) return name as keyof typeof TOOL_ICONS

  // MCP names may include a namespace and an immutable suffix. Match complete
  // words so unrelated names such as "research" retain their fallback.
  const words = new Set(name.split(/[^a-z0-9]+/))
  if (words.has("search") || words.has("find")) return "search"
  if (
    words.has("fetch") ||
    words.has("crawl") ||
    words.has("scrape") ||
    words.has("browse") ||
    (words.has("tavily") && words.has("extract"))
  )
    return "web"
  if (words.has("sql")) return "sql"
  if (words.has("email") || words.has("mail")) return "email"
  if (words.has("message") || words.has("comment")) return "message"
  if (words.has("calendar")) return "calendar"
  if (words.has("meeting")) return "meeting"
  if (words.has("task") || words.has("tasks") || words.has("todos"))
    return "task"
  if (words.has("document") || words.has("file") || words.has("extract"))
    return "file"
  if (words.has("skill")) return "skill"
}

type BuiltinToolIconProps = {
  functionName?: string | null
  toolKind?: string
  provider?: unknown
  inProcess?: boolean
  className?: string
  fallback?: IconComponent
}

/** Uses capability-specific icons and preserves the caller's unknown-tool fallback. */
export function BuiltinToolIcon({
  functionName,
  toolKind,
  provider,
  inProcess,
  className = inProcess ? "size-4" : undefined,
  fallback: Fallback = WrenchIcon,
}: BuiltinToolIconProps) {
  // Streaming calls already have a function name while their kind is still unknown.
  const integration =
    functionName === "connect_integration"
      ? integrationCatalog.find((entry) => entry.provider === provider)
      : toolKind === "integration" || toolKind === "unknown"
        ? integrationCatalog.find((entry) =>
            functionName?.startsWith(`${entry.provider}_`)
          )
        : undefined
  const src =
    integration?.icon ??
    (functionName ? BUILTIN_TOOL_ICON_PATHS[functionName] : undefined)
  if (!src) {
    const iconKey =
      toolKind === "knowledge"
        ? "search_knowledge"
        : toolIconKey(functionName ?? "")
    if (inProcess && toolKind !== "knowledge") {
      const name = processToolIcon(functionName, toolKind, iconKey)
      if (name) return <ProcessIcon name={name} className={className} />
    }
    const Icon = iconKey ? TOOL_ICONS[iconKey] : Fallback
    return <Icon className={className} />
  }

  return (
    <img
      src={src}
      alt=""
      aria-hidden="true"
      width={24}
      height={24}
      className={cn("object-contain", className)}
      decoding="async"
    />
  )
}
