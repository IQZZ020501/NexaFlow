"use client"

import * as React from "react"

import type { TFunction } from "@/i18n"
import type { Agent, AgentApprovalMode } from "@/lib/api/agents"

import { AgentApprovalModeMenu } from "./agent-approval-mode-menu"
import {
  AgentAttachmentList,
  appendAttachmentFiles,
  transferredFiles,
} from "./agent-attachment-list"
import { AgentChatSubmitButton } from "./agent-chat-submit-button"
import { AgentFilePicker } from "./agent-file-picker"
import { AgentPromptBar, AgentPromptInput } from "./agent-prompt-bar"

export type AgentChatComposerApi = {
  setDraft: (value: string) => void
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
  composerApiRef?: React.RefObject<AgentChatComposerApi | null>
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
  const debug = props.mode === "debug" ? props : undefined
  const [localQuestion, setLocalQuestion] = React.useState("")
  const controlledQuestion = debug?.onControlledQuestionChange
    ? debug.controlledQuestion
    : undefined
  const question = controlledQuestion ?? localQuestion
  const setQuestion = debug?.onControlledQuestionChange ?? setLocalQuestion
  const authorizing = debug?.authorizing ?? false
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
      setDraft: (value) => setQuestion(value),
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

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    if (isReadingFiles || authorizing) {
      event.preventDefault()
      return
    }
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
        onChange={(event) => setQuestion(event.target.value)}
        onPaste={(event) => {
          if (isSending) return
          const pasted = transferredFiles(event.clipboardData)
          if (!pasted.length) return
          event.preventDefault()
          addFiles(pasted)
        }}
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault()
            event.currentTarget.form?.requestSubmit()
          }
        }}
        placeholder={placeholder}
        aria-label={inputLabel}
        enterKeyHint="send"
        autoComplete="off"
        disabled={authorizing || debugBlocked}
        maxLength={4000}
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
        <div className="bui-prompt-attach">
          <AgentFilePicker
            disabled={
              isSending || isRunsLoading || isReadingFiles || debugBlocked
            }
            onFiles={addFiles}
            t={t}
          />
        </div>
        <div className="bui-prompt-actions">
          <AgentApprovalModeMenu
            value={approvalMode}
            onChange={onApprovalModeChange}
            disabled={isSending || debugBlocked}
            t={t}
          />
          <AgentChatSubmitButton
            answering={answering}
            isRunning={isSending}
            hasInput={!authorizing && Boolean(question.trim())}
            sendDisabled={sendDisabled}
            onStop={onCancelAsk}
            t={t}
          />
        </div>
      </div>
    </AgentPromptBar>
  )
})
