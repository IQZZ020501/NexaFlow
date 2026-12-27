"use client"

import * as React from "react"

import { AgentSpeechInput, type SpeechTarget } from "./agent-speech-input"
import { useSession } from "@/contexts/session-context"
import type { TFunction } from "@/i18n"
import type { Agent, AgentApprovalMode } from "@/lib/api/agents"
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
import { AgentFilePicker } from "./agent-file-picker"
import { AgentPromptBar, AgentPromptInput } from "./agent-prompt-bar"

const MAX_QUESTION_LENGTH = 4000

export type AgentChatComposerApi = {
  setDraft: (value: string) => void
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
  onAsk: (event: React.FormEvent<HTMLFormElement>, draftText?: string) => void
}

type PublicComposerProps = {
  mode: "public"
  projectUnavailable: boolean
  onClearSendError: () => void
  onSubmitDraft: (draftText: string) => void
}

type ComposerProps = (DebugComposerProps | PublicComposerProps) & {
  isEmptyConversation: boolean
  modelName?: string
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
  const controlledQuestion = debug?.onControlledQuestionChange
    ? debug.controlledQuestion
    : undefined
  const question = controlledQuestion ?? localQuestion
  const setQuestion = debug?.onControlledQuestionChange ?? setLocalQuestion
  const authorizing = debug?.authorizing ?? false
  const hasInput =
    !!question.trim() ||
    (!isSending && !answering && files.some(isPastedTextUpload))
  const debugBlocked =
    !!debug &&
    (debug.isDirty || isRunsLoading || debug.agentStatus !== "active")
  const sendDisabled =
    props.mode === "public"
      ? isReadingFiles || props.projectUnavailable
      : !isSending && (debugBlocked || isReadingFiles)

  React.useImperativeHandle(
    composerApiRef,
    () => ({
      setDraft(value) {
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
    [setQuestion]
  )

  function addFiles(selected: File[]) {
    if (props.mode === "public") props.onClearSendError()
    setFiles((current) => appendAttachmentFiles(current, selected))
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
    if (isReadingFiles || authorizing) {
      event.preventDefault()
      return
    }
    resetCapture()
    if (props.mode === "public") {
      event.preventDefault()
      props.onSubmitDraft(question)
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
    props.onAsk(event, question)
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
      {files.length > 0 ? (
        <div className="bui-prompt-files">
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
    </AgentPromptBar>
  )
})
