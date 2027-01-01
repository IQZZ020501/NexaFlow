"use client"

import { usePathname } from "next/navigation"
import type { ReactNode } from "react"

import { AppTooltipLayer } from "@/components/app/app-tooltip-layer"
import { PageMetadata } from "@/components/app/page-metadata"
import { PrimaryNavigation } from "@/components/app/primary-navigation"
import { TopProgress } from "@/components/app/top-progress"
import { LanguageProvider } from "@/contexts/language-provider"
import { MessageCenterProvider } from "@/contexts/message-center-context"
import { SessionProvider } from "@/contexts/session-context"
import { ThemeProvider } from "@/contexts/theme-provider"

/**
 * Provides application-wide language, theme, and session contexts to its children.
 *
 * @param children - The content rendered within the application providers
 */
export function AppProviders({ children }: { children: ReactNode }) {
  // A third-party frame must not restore a console session or read its workspace.
  const pathname = usePathname()
  if (pathname?.startsWith("/embed/")) {
    return (
      <LanguageProvider>
        {children}
        <AppTooltipLayer />
      </LanguageProvider>
    )
  }
  return (
    <LanguageProvider>
      <PageMetadata />
      <ThemeProvider>
        <SessionProvider>
          <MessageCenterProvider>
            <PrimaryNavigation>{children}</PrimaryNavigation>
            <TopProgress />
            <AppTooltipLayer />
          </MessageCenterProvider>
        </SessionProvider>
      </ThemeProvider>
    </LanguageProvider>
  )
}
