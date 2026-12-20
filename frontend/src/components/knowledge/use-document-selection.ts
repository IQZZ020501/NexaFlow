import * as React from "react"
import {
  getKnowledgeDocumentPage,
  type KnowledgeDocument,
  type KnowledgeDocumentStatusFilter,
  type KnowledgeTask,
} from "@/lib/api/knowledge"
import type { AccessToken } from "@/lib/api-client"

type SelectionEntry = {
  document: KnowledgeDocument
  task?: KnowledgeTask
}

function entries(documents: KnowledgeDocument[], tasks: KnowledgeTask[]) {
  const byDocument = new Map(tasks.map((task) => [task.document_id, task]))
  return documents.map((document) => ({
    document,
    task: byDocument.get(document.id),
  }))
}

export function useDocumentSelection(
  token: AccessToken,
  workspaceId: string | null,
  baseId: string | null,
  search: string,
  folder: string | undefined,
  status: KnowledgeDocumentStatusFilter | "all",
  documents: KnowledgeDocument[],
  tasks: KnowledgeTask[],
  total: number,
  onError: (error: unknown) => void,
  onListChanged: () => void
) {
  const scope = JSON.stringify([workspaceId, baseId, search, folder, status])
  const generation = React.useRef(0)
  const [loading, setLoading] = React.useState(false)
  const [selection, setSelection] = React.useState(
    new Map<string, SelectionEntry>()
  )
  const page = React.useMemo(
    () => entries(documents, tasks),
    [documents, tasks]
  )

  function clearSelection() {
    generation.current++
    setSelection(new Map())
    setLoading(false)
  }

  React.useEffect(() => {
    // A selection only applies to the exact filter and knowledge base it came from.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    clearSelection()
    return () => {
      // Invalidate outstanding page reads after the filter changes.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      generation.current++
    }
  }, [scope])

  function deselect(ids: string[]) {
    setSelection((current) => {
      const next = new Map(current)
      for (const id of ids) next.delete(id)
      return next
    })
  }

  function togglePage(checked: boolean, id?: string) {
    setSelection((current) => {
      const next = new Map(current)
      for (const entry of page) {
        const key = entry.document.id
        if (id && key !== id) continue
        if (checked) next.set(key, entry)
        else next.delete(key)
      }
      return next
    })
  }

  async function selectAll() {
    if (!workspaceId || !baseId || loading) return
    const request = ++generation.current
    setLoading(true)
    try {
      const next = new Map<string, SelectionEntry>()
      for (let offset = 0; offset < total; offset += 200) {
        const result = await getKnowledgeDocumentPage(
          token,
          workspaceId,
          baseId,
          {
            limit: 200,
            offset,
            search,
            folder,
            status: status === "all" ? undefined : status,
            sortBy: "created_at",
            sortDirection: "asc",
          }
        )
        if (request !== generation.current) return
        if (result.total !== total || !result.items.length)
          return onListChanged()
        for (const entry of entries(result.items, result.document_tasks)) {
          next.set(entry.document.id, entry)
        }
      }
      if (next.size !== total) return onListChanged()
      setSelection(next)
    } catch (error) {
      if (request === generation.current) onError(error)
    } finally {
      if (request === generation.current) setLoading(false)
    }
  }

  const selected = React.useMemo(() => {
    const current = new Map(selection)
    for (const entry of page) {
      if (current.has(entry.document.id)) current.set(entry.document.id, entry)
    }
    return Array.from(current.values())
  }, [page, selection])

  return {
    selection,
    selectAll,
    loading,
    clearSelection,
    deselect,
    togglePage,
    selectedDocuments: selected.map(({ document }) => document),
    selectedIndexTasks: selected.flatMap(({ task }) =>
      task?.task_type === "index" && ["queued", "running"].includes(task.status)
        ? [task]
        : []
    ),
  }
}

// Keep large cross-page actions bounded and retain individual failures for retry.
export async function runDocumentBatch<T>(
  items: T[],
  action: (item: T) => Promise<unknown>
) {
  const results: PromiseSettledResult<unknown>[] = []
  for (let start = 0; start < items.length; start += 4) {
    results.push(
      ...(await Promise.allSettled(items.slice(start, start + 4).map(action)))
    )
  }
  return results
}
