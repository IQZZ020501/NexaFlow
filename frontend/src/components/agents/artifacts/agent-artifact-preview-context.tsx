"use client"

import * as React from "react"
import type { PreviewArtifact } from "@/lib/agent-artifacts"

type Selection = {
  ownerId?: string
  artifact: PreviewArtifact
  files: readonly PreviewArtifact[]
  opener: HTMLButtonElement
  expanded: boolean
}

function sameFiles(
  left: readonly PreviewArtifact[],
  right: readonly PreviewArtifact[]
) {
  return (
    left.length === right.length &&
    left.every(
      (file, index) =>
        file.downloadUrl === right[index].downloadUrl &&
        file.filename === right[index].filename &&
        file.relativePath === right[index].relativePath &&
        file.format === right[index].format
    )
  )
}

export const AgentArtifactPreviewContext = React.createContext<ReturnType<
  typeof useAgentArtifactPreview
> | null>(null)

/** One preview per conversation, shared by current and historical answers. */
export function useAgentArtifactPreview(scopeKey: string) {
  const panelId = React.useId()
  const sources = React.useRef(new Map<string, readonly PreviewArtifact[]>())
  const prunePending = React.useRef(false)
  const [state, setState] = React.useState<{
    scopeKey: string
    selection: Selection | null
  }>({ scopeKey, selection: null })
  if (state.scopeKey !== scopeKey) {
    setState({ scopeKey, selection: null })
  }
  const selection = state.scopeKey === scopeKey ? state.selection : null

  const sourceFor = React.useCallback(
    (artifact: PreviewArtifact, ownerId?: string) => {
      // A file may occur in more than one answer. Keep the clicked group
      // unless a handoff moved the file to another component.
      const matches = (file: PreviewArtifact) =>
        file.downloadUrl === artifact.downloadUrl
      const files = ownerId ? sources.current.get(ownerId) : undefined
      if (files) {
        const current = files.find(matches)
        if (current) return { ownerId, files, artifact: current }
      }
      for (const [id, group] of sources.current) {
        const file = group.find(matches)
        if (file) return { ownerId: id, files: group, artifact: file }
      }
    },
    []
  )
  const open = React.useCallback(
    (
      artifact: PreviewArtifact,
      opener: HTMLButtonElement,
      ownerId?: string
    ) => {
      const source = sourceFor(artifact, ownerId) ?? {
        ownerId,
        files: [artifact],
        artifact,
      }
      setState({ scopeKey, selection: { ...source, opener, expanded: false } })
    },
    [scopeKey, sourceFor]
  )
  const selectFile = React.useCallback((file: PreviewArtifact) => {
    setState((current) => {
      const selected = current.selection
      if (!selected || !selected.files.includes(file)) return current
      return { ...current, selection: { ...selected, artifact: file } }
    })
  }, [])
  const toggleExpanded = React.useCallback(() => {
    setState((current) => {
      const selected = current.selection
      if (!selected) return current
      return {
        ...current,
        selection: { ...selected, expanded: !selected.expanded },
      }
    })
  }, [])
  const close = React.useCallback(() => {
    // After a file switch the active card may differ from the original opener.
    const opener =
      selection?.opener.isConnected &&
      selection.opener.getAttribute("aria-expanded") !== "false"
        ? selection.opener
        : (document.querySelector<HTMLButtonElement>(
            `[aria-controls="${panelId}"][aria-expanded="true"]`
          ) ?? selection?.opener)
    setState((current) => ({ ...current, selection: null }))
    requestAnimationFrame(() => {
      if (opener?.isConnected) opener.focus({ preventScroll: true })
    })
  }, [panelId, selection])
  const updateSource = React.useCallback(
    (ownerId: string, files: readonly PreviewArtifact[] = []) => {
      if (files.length) sources.current.set(ownerId, files)
      else sources.current.delete(ownerId)
      if (prunePending.current) return
      prunePending.current = true
      // Answer handoffs can move a card between components in the same commit.
      // Wait until every source has registered before discarding its preview.
      queueMicrotask(() => {
        prunePending.current = false
        setState((current) => {
          const selected = current.selection
          if (!selected) return current
          const source = sourceFor(selected.artifact, selected.ownerId)
          if (!source) return { ...current, selection: null }
          if (
            source.ownerId === selected.ownerId &&
            sameFiles(selected.files, source.files)
          )
            return current
          return { ...current, selection: { ...selected, ...source } }
        })
      })
    },
    [sourceFor]
  )

  return React.useMemo(
    () => ({
      selection,
      panelId,
      open,
      close,
      updateSource,
      selectFile,
      toggleExpanded,
      companionClassName: selection?.expanded
        ? "hidden"
        : "hidden md:flex md:flex-[2]",
    }),
    [selection, panelId, open, close, updateSource, selectFile, toggleExpanded]
  )
}
