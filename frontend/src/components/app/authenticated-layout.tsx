"use client"

import * as React from "react"

import { SessionGate } from "@/components/app/session-gate"
import { ResourcePageCache } from "@/components/resource-folders/resource-page-cache"
import { useSession } from "@/contexts/session-context"
import { TopBar } from "@/components/app/top-bar"

export function AuthenticatedLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const { me, selectedWorkspaceId } = useSession()
  return (
    <SessionGate>
      <div className="min-h-svh overflow-x-clip bg-muted/20">
        <TopBar />
        <main className="theme-page-main flex w-full min-w-0 flex-col overflow-x-clip sm:pb-6">
          <ResourcePageCache key={`${me?.user.id}:${selectedWorkspaceId}`}>
            {children}
          </ResourcePageCache>
        </main>
      </div>
    </SessionGate>
  )
}
