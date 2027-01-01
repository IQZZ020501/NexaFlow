"use client"

import * as React from "react"
import { XIcon } from "lucide-react"

import { BuiltinToolIcon } from "@/components/tools/builtin-tool-icon"
import { AgentSpeechInput, type SpeechTarget } from "./agent-speech-input"
import { useSession } from "@/contexts/session-context"
import type { TFunction } from "@/i18n"
import type {
  Agent,
  AgentApprovalMode,
  AgentChatContext,
  AgentIntegrationSelection,
} from "@/lib/api/agents"
import { integrationCatalog, integrationToolName } from "@/lib/integrations"
import {
  isPastedTextUpload,
  MAX_AGENT_FILE_BYTES,
  pastedTextFile,
} from "@/lib/agent-upload"

import { AgentApprovalModeMenu } from "./agent-approval-mode-menu"
import {
  AgentAttachmentList,
  appendAttachmentFiles,
  transferredFiles,
} from "./agent-attachment-list"
import { AgentChatSubmitButton } from "./agent-chat-submit-button"
import {
  AgentChatContextPicker,
  ChatContextTags,
  type ChatContextTarget,
} from "./agent-chat-context"
import { AgentFilePicker } from "./agent-file-picker"
import { AgentPromptBar, AgentPromptInput } from "./agent-prompt-bar"

const MAX_QUESTION_LENGTH = 4000

export type AgentChatComposerApi = {
  setDraft: (
    value: string,
    integration?: AgentIntegrationSelection,
    context?: AgentChatContext
  ) => void
  getContext: () => AgentChatContext | undefined
  clearContext: () => void
  prefillDraft: (value: string) => void
  clearMatchingDraft: (expected: string) => void
}

type DebugComposerProps = {
  mode: "debug"
  controlledQuestion?: string
  onControlledQuestionChange?: React.Dispatch<React.SetStateAction<string>>
  authorizing: boolean
  isDirty: boolean
  agentStatus: Agent["status"]
  followOutput: () => void
  onAsk: (
    event: React.FormEvent<HTMLFormElement>,
    draftText?: string,
    integration?: AgentIntegrationSelection
  ) => void
}

type PublicComposerProps = {
  mode: "public"
  authorizing?: boolean
  projectUnavailable: boolean
  onConnectWeixin?: (trigger: HTMLButtonElement) => void
  onClearSendError: () => void
  onSubmitDraft: (
    draftText: string,
    integration?: AgentIntegrationSelection
  ) => void
}

type ComposerProps = (DebugComposerProps | PublicComposerProps) & {
  contextTarget?: ChatContextTarget
  isEmptyConversation: boolean
  modelName?: string
  integrations?: Agent["integrations"]
  integrationWorkspaceId?: string
  composerApiRef?: React.RefObject<AgentChatComposerApi | null>
  speech?: SpeechTarget
  files: File[]
  setFiles: React.Dispatch<React.SetStateAction<File[]>>
  answering: boolean
  isSending: boolean
  isRunsLoading: boolean
  isReadingFiles: boolean
  approvalMode: AgentApprovalMode
  onApprovalModeChange: (value: AgentApprovalMode) => void
  onDrop: React.DragEventHandler<HTMLFormElement>
  onCancelAsk: () => void | Promise<void>
  t: TFunction
}

export const AgentChatComposer = React.memo(function AgentChatComposer(
  props: ComposerProps
) {
  const {
    composerApiRef,
    files,
    setFiles,
    answering,
    isSending,
    isRunsLoading,
    isReadingFiles,
    approvalMode,
    onApprovalModeChange,
    onDrop,
    onCancelAsk,
    t,
  } = props
  const { notify } = useSession()
  const formRef = React.useRef<HTMLFormElement>(null)
  const [captureId, resetCapture] = React.useReducer((id) => id + 1, 0)
  const debug = props.mode === "debug" ? props : undefined
  const [localQuestion, setLocalQuestion] = React.useState("")
  const [context, setContext] = React.useState<AgentChatContext>()
  const [picker, setPicker] = React.useState<"knowledge" | "conversation">()
  const [selectedIntegration, setSelection] =
    React.useState<AgentIntegrationSelection>()
  const unavailable = !!selectedIntegration && !props.integrations?.some(
    (item) =>
      item.provider === selectedIntegration.provider &&
      item.operations.length > 0 &&
      (!selectedIntegration.operation ||
        item.operations.includes(selectedIntegration.operation))
  )
  const service = integrationCatalog.find(
    (item) => item.provider === selectedIntegration?.provider
  )
  const controlledQuestion = debug?.onControlledQuestionChange
    ? debug.controlledQuestion
    : undefined
  const question = controlledQuestion ?? localQuestion
  const setQuestion = debug?.onControlledQuestionChange ?? setLocalQuestion
  const authorizing = props.authorizing ?? false
  const hasInput =
    !!question.trim() ||
    (!isSending && !answering && files.some(isPastedTextUpload))
  const debugBlocked =
    !!debug &&
    (debug.isDirty || isRunsLoading || debug.agentStatus !== "active")
  const sendDisabled =
    (!isSending && unavailable) ||
    (props.mode === "public"
      ? isReadingFiles || props.projectUnavailable
      : !isSending && (debugBlocked || isReadingFiles))

  React.useImperativeHandle(
    composerApiRef,
    () => ({
      getContext: () => context,
      clearContext() {
        setContext(undefined)
        setPicker(undefined)
      },
      setDraft(value, integration, previousContext) {
        // A failed send must not attach old references or tools to a new draft.
        if ((integration || previousContext) && question) return
        setContext(previousContext)
        setPicker(undefined)
        setSelection(integration)
        // Reset even when a new conversation replaces an already empty draft.
        resetCapture()
        setQuestion(value)
      },
      prefillDraft(value) {
        resetCapture()
        setQuestion(value)
        formRef.current?.querySelector("textarea")?.focus()
      },
      clearMatchingDraft(expected) {
        setQuestion((current) => (current.trim() === expected ? "" : current))
      },
    }),
    [context, question, setQuestion]
  )

  function addFiles(selected: File[]) {
    if (props.mode === "public") props.onClearSendError()
    setFiles((current) => appendAttachmentFiles(current, selected))
  }

  function changeContext(value?: AgentChatContext) {
    if (props.mode === "public") props.onClearSendError()
    setContext(value)
  }

  function handlePaste(event: React.ClipboardEvent<HTMLElement>) {
    const clipboard = event.clipboardData
    const pasted = transferredFiles(clipboard)
    if (pasted.length) {
      if (!isSending && !answering) {
        event.preventDefault()
        addFiles(pasted)
      }
      return
    }
    const input = event.currentTarget
    const selected =
      input instanceof HTMLTextAreaElement
        ? input.selectionEnd - input.selectionStart
        : window.getSelection()?.toString().length ?? 0
    const available = MAX_QUESTION_LENGTH - question.length + selected
    const text = clipboard.getData("text/plain")
    if (isSending || answering) {
      if (text.length > available) {
        event.preventDefault()
        notify("error", t("已达到输入字数上限。"))
      }
      return
    }
    const file = pastedTextFile(text, available)
    if (!file) return
    event.preventDefault()
    if (file.size > MAX_AGENT_FILE_BYTES) {
      notify("error", t("单个文件不能超过 5 MiB"))
      return
    }
    addFiles([file])
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    if (sendDisabled || isReadingFiles || authorizing) {
      event.preventDefault()
      return
    }
    const integration = isSending || answering ? undefined : selectedIntegration
    resetCapture()
    if (props.mode === "public") {
      event.preventDefault()
      if (integration) props.onSubmitDraft(question, integration)
      else props.onSubmitDraft(question)
      return
    }
    props.followOutput()
    if (
      controlledQuestion === undefined &&
      !isSending &&
      !debugBlocked &&
      question.trim()
    ) {
      setLocalQuestion("")
    }
    if (integration) props.onAsk(event, question, integration)
    else props.onAsk(event, question)
  }

  const inputLabel = authorizing
    ? t("请在上方确认是否使用集成")
    : answering
      ? t("输入你的回答")
      : t(debug ? "向 Agent 提问" : "请输入问题")
  let placeholder = inputLabel
  if (debug && !authorizing) {
    if (debug.isDirty) placeholder = t("请先保存配置后再调试")
    else if (!answering) placeholder = t("向 Agent 提问...")
  }

  return (
    <AgentPromptBar
      ref={formRef}
      data-debug={debug ? "" : undefined}
      data-welcome={props.isEmptyConversation ? "" : undefined}
      aria-label={
        props.isEmptyConversation
          ? t(debug ? "开始和 Agent 对话" : "开始新对话")
          : undefined
      }
      aria-busy={isReadingFiles}
      onSubmit={handleSubmit}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) {
          event.preventDefault()
        }
      }}
      onDrop={onDrop}
    >
      <AgentPromptInput
        value={question}
        onValueChange={setQuestion}
        onLimit={() => notify("error", t("已达到输入字数上限。"))}
        onPaste={handlePaste}
        placeholder={placeholder}
        aria-label={inputLabel}
        enterKeyHint="send"
        autoComplete="off"
        disabled={authorizing || debugBlocked}
        maxLength={MAX_QUESTION_LENGTH}
        rows={1}
      />
      {files.length > 0 || selectedIntegration || context ? (
        <div className="bui-prompt-files">
          {context && (
            <ChatContextTags context={context} onChange={changeContext} t={t} />
          )}
          {service && selectedIntegration && (
            <span className="mx-0.5 mb-1 inline-flex max-w-full items-center gap-1.5 rounded-lg border bg-muted/50 py-0.5 pr-1 pl-2 text-xs">
              <BuiltinToolIcon
                functionName="connect_integration"
                provider={service.provider}
                className="size-4 shrink-0"
              />
              <span className="truncate">
                {t(service.name)}
                {selectedIntegration.operation &&
                  ` · ${integrationToolName(
                    `${service.provider}_${selectedIntegration.operation}`,
                    t
                  ) ?? selectedIntegration.operation}`}
              </span>
              <button
                type="button"
                className="inline-flex size-6 max-sm:size-10 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                aria-label={t("移除集成工具")}
                title={t("移除集成工具")}
                onClick={() => setSelection(undefined)}
              >
                <XIcon className="size-3.5" />
              </button>
            </span>
          )}
          {unavailable && (
            <p role="alert" className="mb-1 text-xs text-destructive">
              {t("所选集成工具不可用，请重新选择。")}
            </p>
          )}
          <AgentAttachmentList
            files={files}
            onRemove={(indexToRemove) =>
              setFiles((current) =>
                current.filter((_, index) => index !== indexToRemove)
              )
            }
            t={t}
          />
        </div>
      ) : null}
      <div className="bui-prompt-toolbar justify-between">
        <div className="bui-prompt-actions">
          <div className="bui-prompt-attach">
            <AgentFilePicker
              disabled={
                isSending || isRunsLoading || isReadingFiles || debugBlocked
              }
              onFiles={addFiles}
              onContextPick={props.contextTarget ? setPicker : undefined}
              integrations={props.integrations}
              integrationWorkspaceId={props.integrationWorkspaceId}
              onConnectWeixin={
                props.mode === "public" ? props.onConnectWeixin : undefined
              }
              selectedIntegration={selectedIntegration}
              onIntegrationChange={(choice) => {
                setSelection(choice)
                if (props.mode === "public") props.onClearSendError()
              }}
              t={t}
            />
          </div>
          <AgentApprovalModeMenu
            value={approvalMode}
            onChange={onApprovalModeChange}
            disabled={isSending || debugBlocked}
            t={t}
          />
        </div>
        <div className="bui-prompt-actions">
          {props.speech && (
            <div className="flex shrink-0">
              <AgentSpeechInput
                target={props.speech}
                key={[props.speech.agentId, props.speech.conversation, captureId].join(":")}
                value={question}
                onChange={setQuestion}
                onError={(message) => notify("error", message)}
                disabled={
                  authorizing ||
                  isSending ||
                  debugBlocked ||
                  isRunsLoading ||
                  (props.mode === "public" && props.projectUnavailable)
                }
              />
            </div>
          )}
          {props.modelName && (
            <span
              className="bui-prompt-model truncate text-xs text-muted-foreground"
              title={props.modelName}
            >
              {props.modelName}
            </span>
          )}
          <AgentChatSubmitButton
            answering={answering}
            isRunning={isSending}
            hasInput={!authorizing && hasInput}
            sendDisabled={sendDisabled}
            onStop={onCancelAsk}
            t={t}
          />
        </div>
      </div>
      {picker && props.contextTarget && !isSending && !isRunsLoading && (
        <AgentChatContextPicker
          kind={picker}
          target={props.contextTarget}
          context={context}
          onChange={changeContext}
          onClose={() => setPicker(undefined)}
          returnFocus={() =>
            formRef.current?.querySelector<HTMLElement>(".bui-prompt-input")?.focus()
          }
          t={t}
        />
      )}
    </AgentPromptBar>
  )
})
