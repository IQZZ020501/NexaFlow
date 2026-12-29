"use client"

import * as React from "react"
import { useLanguage } from "@/contexts/language-provider"
import { useConfirmDialog } from "@/components/app/confirm-dialog"
import { Button } from "@/components/ui/button"
import { FilterDropdown } from "@/components/app/filter-dropdown"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"
import {
  useGovernanceContext,
  usePanelRequest,
  type SystemPanelProps,
} from "../system-panel"
import {
  CheckCircle2Icon,
  KeyRoundIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
  XCircleIcon,
} from "lucide-react"
import {
  listSessions,
  listUserSessions,
  listUsers,
  revokeAllUserSessions,
  revokeOtherSessions,
  revokeSession,
  revokeUserSession,
  type RefreshSession,
  type User,
} from "@/lib/api/system"
import { formatDateTime } from "@/lib/display"
import { SystemPagination, type SystemPageSize } from "../pagination-footer"

type UserOption = Pick<User, "id" | "username">
type SecuritySnapshot = {
  targetUserId: string
  sessions: RefreshSession[]
  users: UserOption[]
  page: number
  pageSize: SystemPageSize
}

/**
 * Displays the current user's active sessions and allows administrators to revoke them.
 *
 * Global administrators can inspect and manage sessions for other users.
 */
export function SecurityPanel({
  snapshot,
  onSnapshot,
}: SystemPanelProps<SecuritySnapshot>) {
  const { t, language } = useLanguage()
  const { session, token, reportError } = useGovernanceContext()
  const [confirmAction, confirmDialog] = useConfirmDialog()
  const currentUser = session.me?.user
  const isGlobal = Boolean(currentUser?.is_global_admin)
  const [targetUserId, setTargetUserId] = React.useState(
    snapshot?.targetUserId ?? currentUser?.id ?? ""
  )
  const [users, setUsers] = React.useState<UserOption[]>(snapshot?.users ?? [])
  const [sessions, setSessions] = React.useState(snapshot?.sessions)
  const [page, setPage] = React.useState(snapshot?.page ?? 1)
  const [pageSize, setPageSize] = React.useState<SystemPageSize>(
    snapshot?.pageSize ?? 20
  )
  const [loading, setLoading] = React.useState(true)
  const requestRef = usePanelRequest()
  const dateLocale =
    language === "en" ? "en-US" : language === "zh-Hant" ? "zh-TW" : "zh-CN"
  const rows = sessions ?? []
  const currentPage = Math.min(
    page,
    Math.max(1, Math.ceil(rows.length / pageSize))
  )
  const visibleSessions = rows.slice(
    (currentPage - 1) * pageSize,
    currentPage * pageSize
  )

  React.useEffect(() => {
    onSnapshot?.(
      sessions && { targetUserId, sessions, users, page: currentPage, pageSize }
    )
  }, [currentPage, onSnapshot, pageSize, sessions, targetUserId, users])

  const load = React.useCallback(async () => {
    if (!token || !targetUserId) return
    const id = ++requestRef.current
    setLoading(true)
    if (isGlobal) {
      // A slow directory must not delay displaying the selected user's sessions.
      void listUsers(token)
        .then((next) => {
          if (requestRef.current === id)
            setUsers(next.map(({ id, username }) => ({ id, username })))
        })
        .catch((error) => {
          if (requestRef.current !== id) return
          setUsers([])
          reportError(error)
        })
    }
    try {
      const next = isGlobal
        ? await listUserSessions(token, targetUserId)
        : await listSessions(token)
      if (requestRef.current === id) setSessions(next)
    } catch (error) {
      if (requestRef.current !== id) return
      setSessions(undefined)
      reportError(error)
    } finally {
      if (requestRef.current === id) setLoading(false)
    }
  }, [isGlobal, reportError, requestRef, token, targetUserId])

  React.useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    void load()
  }, [load])

  function selectUser(id: string) {
    if (targetUserId === id) return
    requestRef.current += 1
    setTargetUserId(id)
    setLoading(true)
    setSessions(undefined)
    setPage(1)
  }

  async function revoke(item: RefreshSession) {
    if (!token || loading || !sessions) return
    const id = requestRef.current
    if (
      !(await confirmAction({
        description: t("确认撤销会话"),
        confirmLabel: t("撤销"),
        destructive: true,
      }))
    )
      return
    try {
      if (isGlobal && targetUserId !== session.me?.user.id)
        await revokeUserSession(token, targetUserId, item.id)
      else await revokeSession(token, item.id)
      if (id !== requestRef.current) return
      setSessions((current) =>
        current?.filter((candidate) => candidate.id !== item.id)
      )
      session.notify("success", t("会话已撤销"))
    } catch (error) {
      reportError(error)
    }
  }

  const revokesAnotherUser =
    Boolean(isGlobal) && targetUserId !== session.me?.user.id

  async function revokeAll() {
    if (!token || loading || !sessions) return
    const id = requestRef.current
    if (
      !(await confirmAction({
        description: revokesAnotherUser
          ? t("确认撤销该用户全部会话")
          : t("确认撤销其他会话"),
        confirmLabel: t("撤销"),
        destructive: true,
      }))
    )
      return
    try {
      if (revokesAnotherUser) await revokeAllUserSessions(token, targetUserId)
      else await revokeOtherSessions(token)
      if (id !== requestRef.current) return
      await load()
      session.notify(
        "success",
        t(revokesAnotherUser ? "该用户的全部会话已撤销" : "其他会话已撤销")
      )
    } catch (error) {
      reportError(error)
    }
  }

  if (!currentUser) return null

  return (
    <>
      <Card>
        <CardHeader className="flex-row flex-wrap items-end justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2">
              <KeyRoundIcon className="size-4" />
              {t("会话安全")}
            </CardTitle>
            <CardDescription>
              {t("查看登录设备并及时撤销异常会话")}
            </CardDescription>
          </div>
          <div className="flex flex-wrap gap-2">
            <div className={cn("grid min-w-0 gap-2 max-sm:w-full", isGlobal && "sm:grid-cols-[minmax(0,1fr)_auto]")}>
              {isGlobal ? (
                <FilterDropdown
                  className="h-7 min-w-0"
                  value={targetUserId}
                  onChange={selectUser}
                  ariaLabel={t("选择用户")}
                  options={(users.length ? users : [currentUser]).map(
                    (user) => ({
                      value: user.id,
                      label: user.username,
                    })
                  )}
                />
              ) : null}
              <Button
                variant="outline"
                size="sm"
                className="h-auto min-h-10 whitespace-normal sm:min-h-8"
                onClick={() => void revokeAll()}
                disabled={loading || !sessions}
              >
                <XCircleIcon className="size-4" />
                {t(revokesAnotherUser ? "撤销该用户全部会话" : "撤销其他会话")}
              </Button>
            </div>
            <Button
              variant="outline"
              size="icon"
              onClick={() => void load()}
              disabled={loading}
              aria-label={t("刷新")}
              title={t("刷新")}
            >
              <RefreshCwIcon
                className={cn("size-4", loading && "animate-spin")}
              />
            </Button>
          </div>
        </CardHeader>
        <CardContent aria-busy={loading}>
          {loading && !sessions ? (
            <div
              className="grid min-h-28 place-items-center"
              role="status"
              aria-label={t("正在加载")}
            >
              <LoaderCircleIcon className="animate-spin motion-reduce:animate-none" />
            </div>
          ) : !sessions ? (
            <p
              role="alert"
              className="p-8 text-center text-sm text-muted-foreground"
            >
              {t("请求失败")}
            </p>
          ) : rows.length ? (
            <div className="grid min-w-0 gap-2">
              {visibleSessions.map((item) => (
                <div
                  key={item.id}
                  className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg border p-3 max-sm:flex-col max-sm:items-stretch"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted">
                      <KeyRoundIcon className="size-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div
                        className="truncate text-sm font-medium max-sm:line-clamp-2 max-sm:break-all max-sm:whitespace-normal"
                        title={
                          item.user_agent || item.ip_address || t("未知设备")
                        }
                      >
                        {item.user_agent || item.ip_address || t("未知设备")}
                      </div>
                      <div className="text-xs text-muted-foreground max-sm:break-words">
                        {item.user_agent ? item.ip_address || "—" : "—"} ·{" "}
                        {t("最近使用")}{" "}
                        {formatDateTime(item.last_used_at, dateLocale)}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 max-sm:w-full max-sm:justify-between">
                    {item.is_current ? (
                      <Badge>
                        <CheckCircle2Icon className="mr-1 size-3" />
                        {t("当前会话")}
                      </Badge>
                    ) : null}
                    <Button
                      variant="destructive"
                      size="sm"
                      disabled={loading}
                      onClick={() => void revoke(item)}
                    >
                      {t("撤销")}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
              {t("暂无会话")}
            </div>
          )}
          <SystemPagination
            page={currentPage}
            pageSize={pageSize}
            itemCount={visibleSessions.length}
            total={rows.length}
            hasNext={currentPage * pageSize < rows.length}
            onPageChange={setPage}
            onPageSizeChange={(nextPageSize) => {
              setPageSize(nextPageSize)
              setPage(1)
            }}
          />
        </CardContent>
      </Card>
      {confirmDialog}
    </>
  )
}
