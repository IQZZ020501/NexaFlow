"use client"

import * as React from "react"
import {
  LoaderCircleIcon,
  NetworkIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  XIcon,
} from "lucide-react"
import { Popover as PopoverPrimitive, Tabs as TabsPrimitive } from "radix-ui"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { BuiltinToolIcon } from "@/components/tools/builtin-tool-icon"
import { IconButton } from "@/components/ui/icon-button"
import { Input } from "@/components/ui/input"
import type { TFunction } from "@/i18n"
import type { Agent } from "@/lib/api/agents"
import type { ToolDetail } from "@/lib/api/tools"
import type { WorkflowGraph, WorkflowNodeType } from "@/lib/api/workflows"
import {
  toolDisplayDescription,
  toolSourceDisplayName,
} from "@/lib/tool-display"
import {
  groupTools,
  toolGroupName,
  workflowToolDisabledReason,
} from "@/lib/tool-groups"
import { cn } from "@/lib/utils"
import {
  WORKFLOW_BASIC_NODE_TYPES,
  WORKFLOW_NODE_PRESETS,
  workflowNodeLabel,
} from "@/lib/workflows/graph"

import { NODE_ICONS } from "./workflow-node-icons"

type WorkflowNodePaletteProps = {
  tools: ToolDetail[]
  agents: Agent[]
  graph: WorkflowGraph
  onAdd: (
    type: WorkflowNodeType,
    title?: string,
    config?: Record<string, unknown>
  ) => void
  t: TFunction
  readOnly?: boolean
  disabled?: boolean
  isToolsLoading?: boolean
  toolsError?: string | null
  onRetryTools?: () => void
  anchor?: HTMLElement
  inserting?: boolean
  sourceId?: string
  targetId?: string
  onClose?: () => void
}

/** Rank common next steps without changing which nodes the user can add. */
function suggestedNodes(
  source: WorkflowNodeType,
  target?: WorkflowNodeType
): WorkflowNodeType[] {
  switch (source) {
    case "start":
      if (target === "llm") return ["knowledge", "form-node"]
      if (target === "knowledge") return ["llm", "form-node"]
      return ["llm", "knowledge"]
    case "knowledge":
      return target === "llm"
        ? ["reranker-node", "condition"]
        : ["llm", "reply-node"]
    case "iteration":
      return ["llm", "http", "iteration-end"]
    case "http":
      return ["iteration", "condition", "llm"]
    case "iteration-end":
      return ["end", "llm"]
    case "classifier":
    case "condition":
      return ["reply-node", "llm"]
    case "llm":
      return ["end", "reply-node", "llm"]
    case "agent":
    case "reply-node":
      return ["end", "llm", "condition"]
    default:
      return ["llm", "reply-node"]
  }
}

/**
 * Gets the published version identifier for an agent.
 *
 * @param agent - The agent whose published version identifier is retrieved
 * @returns The published version identifier, or `null` when none is available
 */
function publishedVersionId(agent: Agent) {
  return agent.current_published_version_id ?? null
}

/**
 * Provides a popover for adding workflow nodes, tools and agents.
 *
 * @param tools - Tools available for selection
 * @param agents - Agents available for selection
 * @param graph - Current workflow graph used to determine node availability and references
 * @param onAdd - Callback invoked when a node is selected
 * @param t - Translation function for localized labels and descriptions
 * @param readOnly - Whether the palette should be hidden
 * @param disabled - Whether node selection is disabled
 * @param isToolsLoading - Whether tools are currently loading
 * @param toolsError - Error message from loading tools, if any
 * @param onRetryTools - Callback for retrying a failed tool load
 */
export function WorkflowNodePalette({
  tools,
  agents,
  graph,
  onAdd,
  t,
  readOnly = false,
  disabled = false,
  isToolsLoading = false,
  toolsError = null,
  onRetryTools,
  anchor,
  inserting,
  sourceId,
  targetId,
  onClose,
}: WorkflowNodePaletteProps) {
  const [open, setOpen] = React.useState(false)
  const [tab, setTab] = React.useState("basic")
  const [search, setSearch] = React.useState("")

  const query = search.trim().toLowerCase()
  const visibleTools = tools.filter(
    (tool) =>
      (tool.kind === "builtin" || tool.kind === "mcp") &&
      tool.can_view &&
      tool.function_name !== "inline_python" &&
      ![
        "create_artifact",
        "bash",
        "run_skill_script",
        "install_skill_dependencies",
      ].includes(tool.function_name)
  )
  const visibleGroups = groupTools(visibleTools).filter(
    (group) =>
      !query ||
      `${toolGroupName(group, t)} ${group.tools[0]!.kind === "mcp" ? t("MCP 工具") : toolDisplayDescription(group.tools[0]!, t)}`
        .toLowerCase()
        .includes(query)
  )
  const availableAgents = agents.filter(
    (agent) =>
      agent.app_type === "agent" &&
      agent.status === "active" &&
      agent.published &&
      agent.publication_scope !== "private" &&
      Boolean(publishedVersionId(agent)) &&
      (!query ||
        `${agent.name} ${agent.description}`.toLowerCase().includes(query))
  )
  const startNodeId =
    graph.nodes.find((node) => node.data.type === "start")?.id ?? "start"

  function close() {
    setOpen(false)
    onClose?.()
  }

  function add(
    type: WorkflowNodeType,
    title?: string,
    config?: Record<string, unknown>
  ) {
    if (disabled) return
    onAdd(type, title, config)
    close()
  }

  if (readOnly) return null

  const source = graph.nodes.find((node) => node.id === sourceId)?.data.type
  const target = graph.nodes.find((node) => node.id === targetId)?.data.type
  const end = graph.nodes.find((node) => node.data.type === "end")
  // A free branch can join an existing end even if a sibling already leads there.
  const hideEnd =
    inserting ||
    Boolean(targetId) ||
    (end &&
      graph.edges.some(
        (edge) =>
          edge.source === sourceId &&
          !edge.sourceHandle &&
          edge.target === end.id
      ))
  const basic = WORKFLOW_BASIC_NODE_TYPES.map((type) => {
    const existing =
      type === "end"
        ? Boolean(end)
        : type === "start" &&
          graph.nodes.some((node) => node.data.type === "start")
    const connectEnd = anchor && existing && type === "end"
    return {
      id: type,
      type,
      label: connectEnd ? t("连接到结束节点") : workflowNodeLabel(type, t),
      alias:
        type === "llm"
          ? t("AI 回答")
          : type === "knowledge"
            ? t("知识库检索")
            : "",
      disabled: existing && !connectEnd,
      onClick: () => add(type),
    }
  }).filter(
    ({ type }) => !anchor || (type !== "start" && !(type === "end" && hideEnd))
  )
  const presets = WORKFLOW_NODE_PRESETS.map((preset) => ({
    id: preset.id,
    type: preset.type,
    label: t(preset.label),
    alias: "",
    disabled: false,
    onClick: () =>
      add(preset.type, t(preset.label), preset.config(t, startNodeId)),
  }))
  const nodeQuery = query.replaceAll(" ", "")
  const choices = [...basic, ...presets].filter(
    ({ label, alias }) =>
      !nodeQuery ||
      [label, alias].some((name) =>
        name.toLowerCase().replaceAll(" ", "").includes(nodeQuery)
      )
  )
  const suggested: typeof choices =
    anchor && source && !query
      ? suggestedNodes(source, target)
          .flatMap((type) =>
            basic.filter((item) => item.type === type && !item.disabled)
          )
          .slice(0, 2)
      : []
  const remaining = choices.filter((item) => !suggested.includes(item))

  function nodeGroup(items: typeof choices, title?: string, highlight = false) {
    return (
      <fieldset className="min-w-0">
        {title ? (
          <legend className="mb-2 text-xs font-medium text-muted-foreground">
            {title}
          </legend>
        ) : null}
        <div className="grid grid-cols-2 gap-2">
          {items.map(({ id, type, label, disabled, onClick }) => {
            const Icon = NODE_ICONS[type]
            return (
              <button
                key={id}
                type="button"
                disabled={disabled}
                className={cn(
                  "flex min-h-10 items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium transition-colors outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40 max-sm:min-h-11",
                  highlight
                    ? "bg-primary/10 text-primary hover:bg-primary/15"
                    : "bg-muted/40"
                )}
                onClick={onClick}
              >
                <Icon className="size-4 shrink-0" />
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {label}
                </span>
              </button>
            )
          })}
        </div>
      </fieldset>
    )
  }

  return (
    <PopoverPrimitive.Root
      open={Boolean(anchor) || open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen)
        if (!nextOpen) onClose?.()
        if (nextOpen) {
          setTab("basic")
          setSearch("")
        }
      }}
    >
      {anchor ? (
        <PopoverPrimitive.Anchor virtualRef={{ current: anchor }} />
      ) : (
        <PopoverPrimitive.Trigger asChild>
          <Button
            type="button"
            variant="outline"
            aria-label={t("添加节点")}
            disabled={disabled}
          >
            <PlusIcon />
            <span className="hidden sm:inline">{t("添加节点")}</span>
          </Button>
        </PopoverPrimitive.Trigger>
      )}
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          aria-label={t("节点库")}
          align={anchor ? "center" : "end"}
          onCloseAutoFocus={
            anchor
              ? (event) => {
                  event.preventDefault()
                  if (document.activeElement === document.body)
                    anchor.focus({ preventScroll: true })
                }
              : undefined
          }
          sideOffset={8}
          collisionPadding={12}
          className="z-50 flex h-[32rem] max-h-[calc(100svh-2rem)] w-[min(26rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-xl outline-none max-sm:h-[70svh] max-sm:max-h-[calc(100svh-9rem)] max-sm:w-[calc(100vw-1.5rem)]"
        >
          <div className="flex items-center gap-2 border-b px-4 py-3">
            <p className="min-w-0 flex-1 truncate text-sm font-semibold">
              {t("节点库")}
            </p>
            <IconButton label={t("关闭")} className="sm:hidden" onClick={close}>
              <XIcon className="size-4" />
            </IconButton>
          </div>
          <TabsPrimitive.Root
            value={tab}
            onValueChange={(next) => {
              setTab(next)
              setSearch("")
            }}
            className="flex min-h-0 flex-1 flex-col"
          >
            <TabsPrimitive.List className="grid grid-cols-3 border-b bg-muted/30 p-1">
              <TabsPrimitive.Trigger
                value="basic"
                className="rounded-md px-2 py-2 text-xs font-medium text-muted-foreground transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-xs"
              >
                {t("基础节点")}
              </TabsPrimitive.Trigger>
              <TabsPrimitive.Trigger
                value="tools"
                className="rounded-md px-2 py-2 text-xs font-medium text-muted-foreground transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-xs"
              >
                {t("工具")}
              </TabsPrimitive.Trigger>
              <TabsPrimitive.Trigger
                value="agents"
                className="rounded-md px-2 py-2 text-xs font-medium text-muted-foreground transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-xs"
              >
                {t("Agent")}
              </TabsPrimitive.Trigger>
            </TabsPrimitive.List>

            <div className="relative mx-3 mt-3">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                role="searchbox"
                aria-label={t("按名称搜索")}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                className="h-8 bg-background pl-8 text-xs"
                placeholder={t("按名称搜索")}
              />
            </div>

            <TabsPrimitive.Content
              value="basic"
              className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3 outline-none"
            >
              {suggested.length
                ? nodeGroup(suggested, t("推荐节点"), true)
                : null}
              {choices.length ? (
                nodeGroup(
                  remaining,
                  suggested.length ? t("其他节点") : undefined
                )
              ) : (
                <p
                  role="status"
                  className="py-8 text-center text-sm text-muted-foreground"
                >
                  {t("没有匹配的节点")}
                </p>
              )}
            </TabsPrimitive.Content>

            <TabsPrimitive.Content
              value="tools"
              className="min-h-0 flex-1 overflow-y-auto p-3 outline-none"
            >
              {toolsError ? (
                <div
                  role="alert"
                  className="mb-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3"
                >
                  <p className="text-sm font-medium">{t("工具加载失败")}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {toolsError}
                  </p>
                  {onRetryTools ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="mt-3"
                      disabled={isToolsLoading}
                      onClick={onRetryTools}
                    >
                      {isToolsLoading ? (
                        <LoaderCircleIcon className="animate-spin" />
                      ) : (
                        <RefreshCwIcon />
                      )}
                      {t("重试")}
                    </Button>
                  ) : null}
                </div>
              ) : null}
              {isToolsLoading && !visibleGroups.length ? (
                <div className="flex min-h-40 items-center justify-center gap-2 text-sm text-muted-foreground">
                  <LoaderCircleIcon className="size-4 animate-spin" />
                  {t("正在加载工具")}
                </div>
              ) : visibleGroups.length ? (
                <div className="space-y-2">
                  {visibleGroups.map((group) => {
                    const tool = group.tools[0]!
                    const isMcp = tool.kind === "mcp"
                    const name = toolGroupName(group, t)
                    const disabledReason = group.tools.some(
                      (item) => !workflowToolDisabledReason(item)
                    )
                      ? null
                      : workflowToolDisabledReason(tool)
                    return (
                      <button
                        key={group.id}
                        type="button"
                        aria-label={name}
                        title={disabledReason ? t(disabledReason) : undefined}
                        disabled={Boolean(disabledReason)}
                        className="flex w-full items-start gap-3 rounded-lg border bg-background p-3 text-left transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
                        onClick={() => {
                          if (disabledReason) return
                          add(
                            "tool",
                            name,
                            isMcp
                              ? {
                                  mcp_source_id: tool.source.id,
                                  tool: { tool_id: "", version_id: "" },
                                  arguments: {},
                                }
                              : {
                                  tool: {
                                    tool_id: tool.id,
                                    version_id: tool.current_version_id,
                                  },
                                  arguments: {},
                                }
                          )
                        }}
                      >
                        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-indigo-500/10 text-indigo-600 dark:text-indigo-400">
                          <BuiltinToolIcon
                            functionName={tool.function_name}
                            fallback={isMcp ? NetworkIcon : undefined}
                            className="size-4"
                          />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5">
                            <span className="truncate text-sm font-medium">
                              {name}
                            </span>
                            <Badge
                              variant="outline"
                              className="shrink-0 text-[10px]"
                            >
                              {isMcp
                                ? t("MCP 工具")
                                : toolSourceDisplayName(tool.source, t)}
                            </Badge>
                          </span>
                          {!isMcp && toolDisplayDescription(tool, t) ? (
                            <span className="mt-0.5 line-clamp-2 block text-xs leading-5 text-muted-foreground">
                              {toolDisplayDescription(tool, t)}
                            </span>
                          ) : null}
                          {!disabledReason &&
                          group.tools.some(
                            (item) => item.approval === "each_call"
                          ) ? (
                            <span className="mt-0.5 block text-xs text-muted-foreground">
                              {t("需要逐次审批")}
                            </span>
                          ) : null}
                          {disabledReason ? (
                            <span className="mt-1 block text-xs font-medium text-amber-700 dark:text-amber-400">
                              {t(disabledReason)}
                            </span>
                          ) : null}
                        </span>
                      </button>
                    )
                  })}
                </div>
              ) : toolsError ? null : (
                <div className="flex min-h-40 items-center justify-center rounded-lg border border-dashed text-sm text-muted-foreground">
                  {t("暂无可用工具")}
                </div>
              )}
            </TabsPrimitive.Content>

            <TabsPrimitive.Content
              value="agents"
              className="min-h-0 flex-1 overflow-y-auto p-3 outline-none"
            >
              {availableAgents.length ? (
                <div className="space-y-2">
                  {availableAgents.map((agent) => {
                    const Icon = NODE_ICONS.agent
                    const versionId = publishedVersionId(agent)
                    return (
                      <button
                        key={agent.id}
                        type="button"
                        aria-label={agent.name}
                        className="flex w-full items-start gap-3 rounded-lg border bg-background p-3 text-left transition-colors hover:bg-muted"
                        onClick={() =>
                          add("agent", agent.name, {
                            agent_id: agent.id,
                            agent_version_id: versionId,
                            input: `{{${startNodeId}.question}}`,
                          })
                        }
                      >
                        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-sky-500/10 text-sky-600 dark:text-sky-400">
                          <Icon className="size-4" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium">
                            {agent.name}
                          </span>
                          {agent.description ? (
                            <span className="mt-0.5 line-clamp-2 block text-xs leading-5 text-muted-foreground">
                              {agent.description}
                            </span>
                          ) : null}
                        </span>
                      </button>
                    )
                  })}
                </div>
              ) : (
                <div className="flex min-h-40 items-center justify-center rounded-lg border border-dashed text-sm text-muted-foreground">
                  {t("暂无可用 Agent")}
                </div>
              )}
            </TabsPrimitive.Content>
          </TabsPrimitive.Root>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
}
