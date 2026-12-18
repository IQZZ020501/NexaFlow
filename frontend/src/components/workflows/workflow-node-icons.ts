import type { ComponentType } from "react"
import {
  BotIcon,
  BracesIcon,
  BrainCircuitIcon,
  ClipboardListIcon,
  FileTextIcon,
  FlagIcon,
  GlobeIcon,
  RepeatIcon,
  ListChecksIcon,
  GitBranchIcon,
  ListFilterIcon,
  MessageSquareMoreIcon,
  PlayIcon,
  RouteIcon,
  TextCursorInputIcon,
  WrenchIcon,
} from "lucide-react"

import { KnowledgeIcon } from "@/components/knowledge/knowledge-icon"
import type { WorkflowNodeType } from "@/lib/api/workflows"

export const NODE_ICONS: Record<
  WorkflowNodeType,
  ComponentType<{ className?: string }>
> = {
  start: PlayIcon,
  end: FlagIcon,
  llm: BrainCircuitIcon,
  classifier: RouteIcon,
  knowledge: KnowledgeIcon,
  "reranker-node": ListFilterIcon,
  "form-node": ClipboardListIcon,
  "document-extract-node": FileTextIcon,
  condition: GitBranchIcon,
  "reply-node": MessageSquareMoreIcon,
  template: TextCursorInputIcon,
  http: GlobeIcon,
  iteration: RepeatIcon,
  "iteration-end": ListChecksIcon,
  variable: BracesIcon,
  tool: WrenchIcon,
  agent: BotIcon,
  mcp: WrenchIcon,
}
