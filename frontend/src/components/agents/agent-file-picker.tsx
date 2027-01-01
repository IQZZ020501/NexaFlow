"use client"

import { useLayoutEffect, useRef, useState } from "react"
import Image from "next/image"
import { FolderOpenIcon, MessagesSquareIcon, PaperclipIcon, PlusIcon } from "lucide-react"
import { KnowledgeIcon } from "@/components/knowledge/knowledge-icon"
import { BuiltinToolIcon } from "@/components/tools/builtin-tool-icon"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import type { TFunction } from "@/i18n"
import { isAgentUploadFile } from "@/lib/agent-upload"
import type {
  AgentIntegration,
  AgentIntegrationSelection,
} from "@/lib/api/agents"
import { integrationCatalog, integrationToolName } from "@/lib/integrations"
import { AgentIntegrationPicker } from "./agent-integration-picker"

export function AgentFilePicker({
  disabled,
  onFiles,
  t,
  label,
  integrations,
  integrationWorkspaceId,
  selectedIntegration,
  onIntegrationChange,
  onContextPick,
  onConnectWeixin,
}: {
  disabled: boolean
  onFiles: (files: File[]) => void
  t: TFunction
  label?: string
  integrations?: AgentIntegration[]
  integrationWorkspaceId?: string
  selectedIntegration?: AgentIntegrationSelection
  onIntegrationChange?: (value?: AgentIntegrationSelection) => void
  onContextPick?: (kind: "knowledge" | "conversation") => void
  onConnectWeixin?: (trigger: HTMLButtonElement) => void
}) {
  const fileInput = useRef<HTMLInputElement>(null)
  const folderInput = useRef<HTMLInputElement>(null)
  const [error, setError] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [provider, setProvider] = useState<AgentIntegration["provider"]>()
  const [bounds, setBounds] = useState({ width: 0, left: 0, top: 0 })
  const trigger = useRef<HTMLButtonElement>(null)
  const openingDialog = useRef(false)
  const available =
    integrationWorkspaceId && onIntegrationChange
      ? integrations?.filter(
          (item) =>
            item.operations.length &&
            integrationCatalog.some((entry) => entry.provider === item.provider)
        )
      : undefined
  const grouped = !!available?.length
  const active = available?.find((item) => item.provider === provider)
  const buttonLabel =
    label ?? t(grouped || onConnectWeixin ? "添加" : "添加附件")
  const itemClass = grouped
    ? "min-h-8 cursor-pointer gap-2 rounded-lg px-2 py-1 text-sm focus:bg-muted data-current:bg-muted"
    : "gap-2.5 rounded-lg px-2.5 py-2 text-xs font-normal"

  // Radix portals the menu outside the prompt container. Follow the actual
  // composer, including when a preview pane resizes a desktop column.
  useLayoutEffect(() => {
    const button = trigger.current
    const form = button?.form
    if (!grouped || !menuOpen || !button || !form) return
    const measure = () => {
      const rect = form.getBoundingClientRect()
      const anchor = button.getBoundingClientRect()
      setBounds({
        width: rect.width,
        left: rect.left - anchor.left,
        top: anchor.top - rect.top,
      })
    }
    const observer = new ResizeObserver(measure)
    measure()
    observer.observe(form)
    return () => observer.disconnect()
  }, [grouped, menuOpen])
  function select(input: HTMLInputElement | null) {
    if (!input) return
    input.value = ""
    input.click()
  }
  function accept(files: FileList | null) {
    const usable = Array.from(files ?? []).filter(isAgentUploadFile)
    setError(!!files?.length && !usable.length)
    if (usable.length) onFiles(usable)
  }
  return (
    <>
      <input
        ref={fileInput}
        type="file"
        hidden
        multiple
        aria-label={t("上传文件或 ZIP")}
        disabled={disabled}
        onChange={(event) => accept(event.target.files)}
      />
      <input
        ref={(input) => {
          folderInput.current = input
          input?.setAttribute("webkitdirectory", "")
        }}
        type="file"
        hidden
        multiple
        aria-label={t("上传文件夹")}
        disabled={disabled}
        onChange={(event) => accept(event.target.files)}
      />
      <DropdownMenu onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            ref={trigger}
            type="button"
            variant={label ? "outline" : "ghost"}
            size={label ? "sm" : "icon-sm"}
            className={
              label
                ? undefined
                : "rounded-full bg-muted/60 text-muted-foreground hover:text-foreground"
            }
            aria-label={buttonLabel}
            title={buttonLabel}
            disabled={disabled}
          >
            <PlusIcon />
            {label}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          side="top"
          sideOffset={grouped ? bounds.top + 6 : 6}
          alignOffset={grouped ? bounds.left : 0}
          collisionPadding={grouped ? 8 : 0}
          style={
            grouped
              ? { width: bounds.width || "min(32rem, calc(100vw - 1rem))" }
              : undefined
          }
          className={
            grouped
              ? "min-w-0 rounded-2xl p-1.5"
              : "w-44 min-w-44 rounded-xl p-1.5"
          }
          onCloseAutoFocus={(event) => {
            if (active || openingDialog.current) event.preventDefault()
            openingDialog.current = false
          }}
        >
          {grouped && (
            <DropdownMenuLabel className="py-1 text-xs text-muted-foreground">
              {t("添加")}
            </DropdownMenuLabel>
          )}
          <DropdownMenuItem
            className={itemClass}
            onSelect={() => select(fileInput.current)}
          >
            <PaperclipIcon
              aria-hidden="true"
              className="size-3.5"
              strokeWidth={1.75}
            />
            {t("选择文件")}
          </DropdownMenuItem>
          <DropdownMenuItem
            className={itemClass}
            onSelect={() => select(folderInput.current)}
          >
            <FolderOpenIcon
              aria-hidden="true"
              className="size-3.5"
              strokeWidth={1.75}
            />
            {t("选择文件夹")}
          </DropdownMenuItem>
          {onContextPick && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className={itemClass}
                aria-haspopup="dialog"
                onSelect={() => {
                  openingDialog.current = true
                  onContextPick("knowledge")
                }}
              >
                <KnowledgeIcon className="size-3.5" />
                {t("本轮知识库")}
              </DropdownMenuItem>
              <DropdownMenuItem
                className={itemClass}
                aria-haspopup="dialog"
                onSelect={() => {
                  openingDialog.current = true
                  onContextPick("conversation")
                }}
              >
                <MessagesSquareIcon className="size-3.5" />
                {t("引用对话")}
              </DropdownMenuItem>
            </>
          )}
          {grouped && (
            <DropdownMenuLabel className="mt-1 py-1 text-xs text-muted-foreground">
              {t("集成")}
            </DropdownMenuLabel>
          )}
          {available?.map(({ provider, operations }) => {
            const entry = integrationCatalog.find(
              (item) => item.provider === provider
            )!
            const selected = selectedIntegration?.provider === provider
            const summary = operations
              .slice(0, 3)
              .map(
                (operation) =>
                  integrationToolName(`${provider}_${operation}`, t) ??
                  operation
              )
              .join(" · ")
            return (
              <DropdownMenuItem
                key={provider}
                className={itemClass}
                aria-label={t(entry.name)}
                data-current={selected || undefined}
                onSelect={() => setProvider(provider)}
              >
                <BuiltinToolIcon
                  functionName="connect_integration"
                  provider={provider}
                  className="size-4 shrink-0"
                />
                <span className="shrink-0">{t(entry.name)}</span>
                <span className="truncate text-muted-foreground">
                  {operations.length > 3
                    ? t("{summary} 等 {count} 项操作", {
                        summary,
                        count: operations.length,
                      })
                    : summary}
                </span>
              </DropdownMenuItem>
            )
          })}
          {onConnectWeixin && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className={itemClass}
                aria-haspopup="dialog"
                onSelect={() => {
                  if (!trigger.current) return
                  openingDialog.current = true
                  onConnectWeixin(trigger.current)
                }}
              >
                <Image
                  src="/integration-icons/weixin.svg"
                  alt=""
                  width={16}
                  height={16}
                />
                {t("接入微信")}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {!disabled && active && integrationWorkspaceId && onIntegrationChange && (
        <AgentIntegrationPicker
          key={`${integrationWorkspaceId}:${active.provider}`}
          workspaceId={integrationWorkspaceId}
          integration={active}
          selected={selectedIntegration}
          onSelect={onIntegrationChange}
          onClose={() => setProvider(undefined)}
          returnFocus={() =>
            trigger.current?.form
              ?.querySelector<HTMLElement>(".bui-prompt-input")
              ?.focus()
          }
          t={t}
        />
      )}
      {error ? (
        <span role="alert" className="text-xs text-destructive">
          {t("未找到可上传的文件")}
        </span>
      ) : null}
    </>
  )
}
