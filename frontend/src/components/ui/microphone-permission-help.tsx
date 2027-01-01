"use client"

import * as React from "react"
import { XIcon } from "lucide-react"
import { Popover } from "radix-ui"

import { useLanguage } from "@/contexts/language-provider"

import { Button } from "./button"

export function MicrophonePermissionHelp({
  open,
  onOpenChange,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  children: React.ReactElement
}) {
  const { t } = useLanguage()
  const anchor = React.useRef<HTMLDivElement>(null)

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Anchor asChild ref={anchor}>
        {children}
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="end"
          sideOffset={8}
          collisionPadding={12}
          className="z-50 max-h-(--radix-popover-content-available-height) w-88 max-w-[calc(100vw-1.5rem)] overflow-y-auto overscroll-contain rounded-xl border bg-popover p-4 text-sm text-popover-foreground shadow-md"
          onCloseAutoFocus={() => {
            if (document.activeElement === document.body)
              anchor.current?.focus()
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <Popover.Title className="font-medium">
              {t("如何开启麦克风权限")}
            </Popover.Title>
            <Popover.Close asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t("关闭提示")}
                title={t("关闭提示")}
              >
                <XIcon />
              </Button>
            </Popover.Close>
          </div>
          <Popover.Description asChild>
            <ol className="mt-2 list-decimal space-y-1.5 pl-5 leading-relaxed">
              <li>{t("点击地址栏左侧的滑杆或锁形图标，打开网站设置。")}</li>
              <li>{t("将本站的「麦克风」设为「允许」。")}</li>
              <li>{t("再点一次麦克风，若弹出授权请求，选择「允许」。")}</li>
            </ol>
          </Popover.Description>
          <p className="mt-2 text-muted-foreground">
            {t(
              "找不到麦克风选项或已允许仍无法录音？请先保存更改、复制草稿，再刷新本页重试。"
            )}
          </p>
          <details className="mt-3 space-y-2 text-muted-foreground">
            <summary className="cursor-pointer text-foreground">
              {t("查看 Safari 和系统权限设置")}
            </summary>
            <p>
              {t(
                "在 Mac 上，打开「Safari 浏览器 → 设置 → 网站 → 麦克风」，为本站选择「允许」。"
              )}
            </p>
            <p>
              {t(
                "在 macOS 的「系统设置 → 隐私与安全性 → 麦克风」中，开启当前浏览器的权限。"
              )}
            </p>
            <p>
              {t(
                "在 Windows 11 的「设置 → 隐私和安全性 → 麦克风」中，开启「麦克风访问权限」和「允许桌面应用访问麦克风」。"
              )}
            </p>
          </details>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
