"use client"

import * as React from "react"

import type { SystemPageSize } from "@/components/system/pagination-footer"
import type { AgentSkill } from "@/lib/api/agent-skills"
import type { Agent } from "@/lib/api/agents"
import type { Automation } from "@/lib/api/automations"
import type { KnowledgeBase, KnowledgeBaseListItem } from "@/lib/api/knowledge"
import type { ModelProviderCatalog, ModelVisibility, RegisteredModel } from "@/lib/api/llm"
import type { ResourceFolder } from "@/lib/api/resource-folders"
import type { ToolSourceDetail, ToolSummary } from "@/lib/api/tools"
import { ApiError } from "@/lib/api-client"
import type { ResourceSortKey } from "@/lib/resource-sort"
import { CARD_BATCH_SIZE } from "@/lib/use-infinite-scroll"

type ListView = {
  folders: ResourceFolder[]
  selectedFolderId: string | null
  search: string
  sort: ResourceSortKey
}

type Pages = {
  application: ListView & {
    items: Agent[]
    offset: number
    hasMore: boolean
    models: RegisteredModel[]
    bases: KnowledgeBase[]
    skills: AgentSkill[]
  }
  knowledge: ListView & {
    items: KnowledgeBaseListItem[]
    offset: number
    hasMore: boolean
    models: RegisteredModel[]
  }
  model: ListView & {
    items: RegisteredModel[]
    hasMore: boolean
    providers: ModelProviderCatalog[]
    provider: string
    visibility: "all" | ModelVisibility
  }
  tool: ListView & {
    items: ToolSummary[]
    sources: ToolSourceDetail[]
    skills: AgentSkill[]
  }
  automation: { items: Automation[]; page: number; pageSize: SystemPageSize; total: number }
}

function createCache() {
  const pages: Partial<Pages> = {}
  const positions = new Map<keyof Pages, { panel: number; window: number }>()
  return {
    positions,
    read<K extends keyof Pages>(key: K) {
      return pages[key]
    },
    save<K extends keyof Pages>(key: K, value: Pages[K]) {
      pages[key] = value
    },
    clear(key: keyof Pages) {
      delete pages[key]
      positions.delete(key)
    },
  }
}

const CacheContext = React.createContext<ReturnType<typeof createCache> | null>(null)

// The authenticated layout keys this boundary by user and workspace. Old
// requests can only reach the discarded instance, even after switching back.
export function ResourcePageCache({ children }: { children: React.ReactNode }) {
  const [cache] = React.useState(createCache)
  return <CacheContext.Provider value={cache}>{children}</CacheContext.Provider>
}

export function useResourcePage<K extends keyof Pages>(key: K, list = true) {
  const cache = React.useContext(CacheContext)
  const [initial] = React.useState(() => list ? cache?.read(key) : undefined)
  const panelRef = React.useRef<HTMLDivElement>(null)

  React.useLayoutEffect(() => {
    if (!cache || !list) return
    const panel = panelRef.current
    const position = cache.positions.get(key) ?? { panel: 0, window: 0 }
    if (initial && panel) panel.scrollTop = position.panel
    // Primary navigation resets the window in its parent layout effect.
    const top = position.window
    const frame = initial && top
      ? window.requestAnimationFrame(() => window.scrollTo({ top, behavior: "instant" }))
      : null
    function rememberWindow() {
      position.window = window.scrollY
    }
    window.addEventListener("scroll", rememberWindow, { passive: true })
    return () => {
      if (frame !== null) window.cancelAnimationFrame(frame)
      window.removeEventListener("scroll", rememberWindow)
      if (cache.read(key)) {
        position.panel = panel?.scrollTop ?? 0
        cache.positions.set(key, position)
      }
    }
  }, [cache, initial, key, list])

  return React.useMemo(() => ({
    initial,
    panelRef,
    read: () => cache?.read(key),
    save(value: Pages[K]) {
      if (list) cache?.save(key, value)
    },
    update(change: (current: Pages[K]) => Pages[K]) {
      const current = cache?.read(key)
      if (cache && current) cache.save(key, change(current))
    },
    clear() {
      cache?.clear(key)
    },
  }), [cache, initial, key, list])
}

export function canKeepSnapshot(error: unknown) {
  return !(error instanceof ApiError) || error.status >= 500
}

// Revalidate the entire loaded range without exceeding the API page limit.
export async function refreshCards<T>(
  count: number,
  fetchPage: (options: { limit: number; offset: number }) => Promise<T[]>,
  isCurrent: () => boolean
) {
  const target = Math.max(1, Math.ceil(count / CARD_BATCH_SIZE)) * CARD_BATCH_SIZE
  const items: T[] = []
  while (items.length < target) {
    const limit = Math.min(200, target - items.length)
    const batch = await fetchPage({ limit, offset: items.length })
    items.push(...batch)
    if (batch.length < limit || !isCurrent()) break
  }
  return { items, hasMore: items.length === target }
}
