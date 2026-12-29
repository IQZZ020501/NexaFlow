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
  ClipboardIcon,
  CopyIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  Trash2Icon,
  UserPlusIcon,
} from "lucide-react"
import {
  createWorkspaceInvitation,
  deleteWorkspaceInvitation,
  getWorkspaceGovernance,
  getWorkspaceInventory,
  listWorkspaceInvitations,
  revokeWorkspaceInvitation,
  updateWorkspaceGovernance,
  type WorkspaceGovernance,
  type WorkspaceInvitation,
  type WorkspaceInvitationKind,
  type WorkspaceInventory,
} from "@/lib/api/system"
import { Input } from "@/components/ui/input"
import {
  APP_TIME_ZONE,
  displayWorkspaceName,
  formatDateTime,
} from "@/lib/display"
import { copyText } from "@/lib/clipboard"

type GovernanceSnapshot = {
  inventory?: WorkspaceInventory
  policy?: WorkspaceGovernance
  invitations?: WorkspaceInvitation[]
}

function quotaForm(policy?: WorkspaceGovernance) {
  return {
    daily: policy?.daily_run_limit?.toString() ?? "",
    monthly: policy?.monthly_token_limit?.toString() ?? "",
    threshold: policy?.alert_threshold_percent.toString() ?? "",
    retention: policy?.retention_days?.toString() ?? "",
  }
}

function invitationSummary(item: WorkspaceInvitation) {
  return { ...item, token: undefined, invite_url: undefined }
}

/**
 * Manages governance settings, inventory, and invitations for the selected workspace.
 */
export function GovernancePanel({
  snapshot,
  onSnapshot,
}: SystemPanelProps<GovernanceSnapshot>) {
  const { t, language } = useLanguage()
  const {
    session,
    token,
    manageableWorkspaces,
    selectedWorkspaceId,
    selectedWorkspace,
    reportError,
  } = useGovernanceContext()
  const [confirmAction, confirmDialog] = useConfirmDialog()
  const [confirmed, setConfirmed] = React.useState<GovernanceSnapshot>(
    snapshot ?? {}
  )
  const { inventory, policy, invitations } = confirmed
  const [form, setForm] = React.useState(() => quotaForm(policy))
  const requestRef = usePanelRequest()
  React.useEffect(() => {
    onSnapshot?.(confirmed)
  }, [confirmed, onSnapshot])

  const [invite, setInvite] = React.useState<{
    kind: WorkspaceInvitationKind
    username: string
    email: string
    name: string
    role: string
  }>({ kind: "personal", username: "", email: "", name: "", role: "member" })
  const [inviteResult, setInviteResult] =
    React.useState<WorkspaceInvitation | null>(null)
  const [loading, setLoading] = React.useState(true)
  const [policyReady, setPolicyReady] = React.useState(false)
  const [invitesReady, setInvitesReady] = React.useState(false)

  const load = React.useCallback(async () => {
    if (!token || !selectedWorkspaceId) return
    const id = ++requestRef.current
    setLoading(true)
    setPolicyReady(false)
    setInvitesReady(false)

    // Commit each section as it arrives so the invite list cannot hold up the grid.
    let reported = false
    async function read<K extends keyof GovernanceSnapshot>(
      key: K,
      promise: Promise<NonNullable<GovernanceSnapshot[K]>>,
      apply?: (value: NonNullable<GovernanceSnapshot[K]>) => void
    ) {
      try {
        const value = await promise
        if (requestRef.current !== id) return
        setConfirmed((current) => ({ ...current, [key]: value }))
        apply?.(value)
      } catch (error) {
        if (requestRef.current !== id) return
        if (key === "policy") setForm(quotaForm())
        setConfirmed((current) => ({ ...current, [key]: undefined }))
        if (!reported) reportError(error)
        reported = true
      }
    }
    await Promise.all([
      read("inventory", getWorkspaceInventory(token, selectedWorkspaceId)),
      read(
        "policy",
        getWorkspaceGovernance(token, selectedWorkspaceId),
        (value) => {
          setForm(quotaForm(value))
          setPolicyReady(true)
        }
      ),
      read(
        "invitations",
        listWorkspaceInvitations(token, selectedWorkspaceId).then((items) =>
          items.map(invitationSummary)
        ),
        () => setInvitesReady(true)
      ),
    ])
    if (id === requestRef.current) setLoading(false)
  }, [reportError, requestRef, selectedWorkspaceId, token])

  React.useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    void load()
  }, [load])

  async function saveGovernance(event: React.FormEvent) {
    event.preventDefault()
    if (!token || !selectedWorkspaceId || !policyReady) return
    try {
      const updated = await updateWorkspaceGovernance(
        token,
        selectedWorkspaceId,
        {
          daily_run_limit: form.daily ? Number(form.daily) : null,
          monthly_token_limit: form.monthly ? Number(form.monthly) : null,
          alert_threshold_percent: Number(form.threshold),
          retention_days: form.retention ? Number(form.retention) : null,
          timezone: APP_TIME_ZONE,
        }
      )
      setConfirmed((current) => ({ ...current, policy: updated }))
      session.notify("success", t("策略已保存"))
    } catch (error) {
      reportError(error)
    }
  }

  async function createInvite(event: React.FormEvent) {
    event.preventDefault()
    if (!token || !selectedWorkspaceId || !invitesReady) return
    try {
      const created = await createWorkspaceInvitation(
        token,
        selectedWorkspaceId,
        invite.kind === "generic"
          ? { kind: "generic", role: invite.role }
          : invite
      )
      const invitePath =
        created.invite_url ??
        (created.token
          ? `/invite/${created.token}${created.kind === "generic" ? "?mode=generic" : ""}`
          : null)
      const result = {
        ...created,
        invite_url: invitePath
          ? new URL(invitePath, window.location.origin).href
          : null,
      }
      setInviteResult(result)
      setConfirmed((current) => ({
        ...current,
        invitations: [
          invitationSummary(created),
          ...(current.invitations ?? []),
        ],
      }))
      setInvite((current) => ({
        ...current,
        username: "",
        email: "",
        name: "",
      }))
      session.notify("success", t("邀请已创建"))
    } catch (error) {
      reportError(error)
    }
  }

  async function revokeInvite(id: string) {
    if (!token || !selectedWorkspaceId || !invitesReady) return
    if (
      !(await confirmAction({
        description: t("确认撤销邀请"),
        confirmLabel: t("撤销"),
        destructive: true,
      }))
    )
      return
    try {
      await revokeWorkspaceInvitation(token, selectedWorkspaceId, id)
      setConfirmed((current) => ({
        ...current,
        invitations: current.invitations?.map((item) =>
          item.id === id
            ? { ...item, revoked_at: new Date().toISOString() }
            : item
        ),
      }))
      session.notify("success", t("邀请已撤销"))
    } catch (error) {
      reportError(error)
    }
  }

  async function deleteInvite(id: string) {
    if (!token || !selectedWorkspaceId || !invitesReady) return
    if (
      !(await confirmAction({
        description: t("确认删除邀请"),
        confirmLabel: t("删除"),
        destructive: true,
      }))
    )
      return
    try {
      await deleteWorkspaceInvitation(token, selectedWorkspaceId, id)
      setConfirmed((current) => ({
        ...current,
        invitations: current.invitations?.filter((item) => item.id !== id),
      }))
      setInviteResult((current) => (current?.id === id ? null : current))
      session.notify("success", t("邀请已删除"))
    } catch (error) {
      reportError(error)
    }
  }

  async function copyInviteLink() {
    try {
      await copyText(inviteResult?.invite_url ?? inviteResult?.token ?? "")
      session.notify("success", t("已复制"))
    } catch {
      session.notify("error", t("复制失败"))
    }
  }

  if (!selectedWorkspace) return <EmptyState text={t("暂无可管理工作空间")} />
  const dateLocale =
    language === "en" ? "en-US" : language === "zh-Hant" ? "zh-TW" : "zh-CN"
  const cards = [
    ["成员", inventory?.members_total],
    ["团队", inventory?.teams_total],
    ["Agent", inventory?.agents_total],
    ["知识库", inventory?.knowledge_bases_total],
    ["模型", inventory?.models_total],
    ["工具", inventory?.tools_total],
    ["工作流", inventory?.workflows_total],
    ["活跃运行", inventory?.active_runs],
    ["失败运行（24小时）", inventory?.failed_runs_24h],
    ["失败任务（24小时）", inventory?.failed_tasks_24h],
  ] as const
  return (
    <div className="grid min-w-0 gap-4">
      {confirmDialog}
      <Card className="gap-0">
        <CardHeader className="grid gap-5 border-b pb-5 lg:grid-cols-[minmax(0,1fr)_18rem] lg:items-start">
          <div className="min-w-0 space-y-3">
            <CardTitle className="flex items-center gap-2.5 text-lg">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <ShieldCheckIcon className="size-4" />
              </span>
              {t("工作空间治理")}
            </CardTitle>
            <CardDescription className="max-w-5xl space-y-1 leading-6">
              <p>
                {t(
                  "系统管理员可治理全部工作空间，工作空间管理员可治理本空间团队与策略"
                )}
              </p>
              <p>
                {t(
                  "统计整个工作空间的当前资源，不受日期筛选影响；个人列表仅展示有权访问的资源。"
                )}
              </p>
              <p>
                {t(
                  "工具按内置工具（含技能）和 MCP 服务计数，每个 MCP 服务计为一个工具。"
                )}
              </p>
            </CardDescription>
          </div>
          <div className="grid gap-1.5 lg:pt-0.5">
            <span className="text-xs font-medium text-muted-foreground">
              {t("工作空间")}
            </span>
            <div className="flex min-w-0 items-center gap-2">
              <FilterDropdown
                className="h-10 w-full min-w-0 flex-1"
                value={selectedWorkspaceId}
                onChange={session.selectWorkspace}
                ariaLabel={t("选择工作空间")}
                options={manageableWorkspaces.map((workspace) => ({
                  value: workspace.id,
                  label: displayWorkspaceName(workspace, t),
                }))}
              />
              <Button
                variant="outline"
                size="icon"
                className="size-10"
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
          </div>
        </CardHeader>
        <CardContent
          aria-busy={loading && !inventory}
          className="grid gap-3 pt-5 sm:grid-cols-2 lg:grid-cols-5"
        >
          {cards.map(([label, value]) => (
            <div key={label} className="rounded-lg border bg-muted/20 p-3">
              <div className="text-xs text-muted-foreground">{t(label)}</div>
              <div className="mt-1 text-2xl font-semibold">{value ?? "—"}</div>
            </div>
          ))}
        </CardContent>
      </Card>
      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t("配额策略")}</CardTitle>
            <CardDescription>
              {t("先限制运行规模，再根据用量告警调整")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              className="grid gap-3"
              onSubmit={saveGovernance}
              inert={!policyReady}
              aria-busy={loading && !policyReady}
            >
              <Field
                label={t("每日运行上限")}
                value={form.daily}
                onChange={(value) =>
                  setForm((current) => ({ ...current, daily: value }))
                }
                placeholder={policy ? t("不限制") : "—"}
                type="number"
              />
              <Field
                label={t("月度 Token 上限")}
                value={form.monthly}
                onChange={(value) =>
                  setForm((current) => ({ ...current, monthly: value }))
                }
                placeholder={policy ? t("不限制") : "—"}
                type="number"
              />
              <Field
                label={t("告警阈值（百分比）")}
                value={form.threshold}
                onChange={(value) =>
                  setForm((current) => ({ ...current, threshold: value }))
                }
                type="number"
              />
              <Field
                label={`${t("审计日志")} · ${t("保留天数")}`}
                value={form.retention}
                onChange={(value) =>
                  setForm((current) => ({ ...current, retention: value }))
                }
                placeholder={policy ? t("不限制") : "—"}
                type="number"
              />
              <div className="flex justify-end">
                <Button type="submit" disabled={!policyReady}>
                  <ClipboardIcon className="size-4" />
                  {t("保存策略")}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <UserPlusIcon className="size-4" />
              {t("工作空间邀请")}
            </CardTitle>
            <CardDescription>
              {t("指定成员链接仅可领取一次；通用链接 7 天内可重复使用")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form className="grid gap-3" onSubmit={createInvite}>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="grid gap-1 text-sm">
                  <span>{t("邀请方式")}</span>
                  <FilterDropdown
                    className="h-9 w-full"
                    value={invite.kind}
                    onChange={(kind) =>
                      setInvite((current) => ({
                        ...current,
                        kind: kind as WorkspaceInvitationKind,
                        role: kind === "generic" ? "member" : current.role,
                      }))
                    }
                    ariaLabel={t("邀请方式")}
                    options={[
                      { value: "personal", label: t("指定成员") },
                      { value: "generic", label: t("通用邀请") },
                    ]}
                  />
                </label>
                <label className="grid gap-1 text-sm">
                  <span>{t("角色")}</span>
                  <FilterDropdown
                    className="h-9 w-full"
                    value={invite.role}
                    onChange={(role) =>
                      setInvite((current) => ({ ...current, role }))
                    }
                    ariaLabel={t("角色")}
                    options={[
                      { value: "member", label: t("成员") },
                      ...(invite.kind === "personal" &&
                      session.me?.user.is_global_admin
                        ? [{ value: "admin", label: t("工作空间管理员") }]
                        : []),
                    ]}
                  />
                </label>
                {invite.kind === "personal" ? (
                  <>
                    <Field
                      label={t("账号")}
                      value={invite.username}
                      onChange={(value) =>
                        setInvite((current) => ({
                          ...current,
                          username: value,
                        }))
                      }
                      required
                    />
                    <Field
                      label={t("邮箱")}
                      value={invite.email}
                      onChange={(value) =>
                        setInvite((current) => ({ ...current, email: value }))
                      }
                      required
                      type="email"
                    />
                    <Field
                      label={t("姓名")}
                      value={invite.name}
                      onChange={(value) =>
                        setInvite((current) => ({ ...current, name: value }))
                      }
                      required
                    />
                  </>
                ) : (
                  <p className="text-sm text-muted-foreground sm:col-span-2">
                    {t("通用链接在 7 天内可由多人注册，撤销后立即失效")}
                  </p>
                )}
              </div>
              <div className="flex justify-end">
                <Button type="submit" disabled={!invitesReady}>
                  <UserPlusIcon className="size-4" />
                  {t("生成邀请链接")}
                </Button>
              </div>
            </form>
            {inviteResult?.token ? (
              <div className="mt-4 rounded-lg border bg-muted/20 p-3">
                <div className="mb-2 text-sm font-medium">{t("邀请链接")}</div>
                <div className="flex gap-2">
                  <Input
                    readOnly
                    aria-label={t("邀请链接")}
                    value={inviteResult.invite_url ?? inviteResult.token}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    aria-label={t("复制链接")}
                    title={t("复制链接")}
                    onClick={() => void copyInviteLink()}
                  >
                    <CopyIcon className="size-4" />
                  </Button>
                </div>
                {inviteResult.kind === "personal" &&
                inviteResult.email_delivery_status === "queued" ? (
                  <p
                    className="mt-2 text-xs text-emerald-700 dark:text-emerald-400"
                    role="status"
                  >
                    {t("邀请邮件已加入发送队列")}
                  </p>
                ) : null}
                {inviteResult.kind === "personal" &&
                inviteResult.email_delivery_status === "not_configured" ? (
                  <p
                    className="mt-2 text-xs text-amber-700 dark:text-amber-400"
                    role="status"
                  >
                    {t("邮件服务尚未配置，邀请邮件未发送；你仍可复制邀请链接")}
                  </p>
                ) : null}
              </div>
            ) : null}
            <div className="mt-4 grid gap-2">
              {invitations?.map((item) => (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm"
                >
                  <div>
                    <div className="font-medium">
                      {item.kind === "generic"
                        ? t("通用邀请")
                        : `${item.name} · ${item.email}`}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {t(item.role === "admin" ? "工作空间管理员" : "成员")} ·{" "}
                      {formatDateTime(item.expires_at, dateLocale)}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {item.revoked_at || item.accepted_at ? (
                      <Badge variant="secondary">
                        {t(item.revoked_at ? "已撤销" : "邀请已接受")}
                      </Badge>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={!invitesReady}
                        onClick={() => void revokeInvite(item.id)}
                      >
                        {t("撤销")}
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!invitesReady}
                      onClick={() => void deleteInvite(item.id)}
                    >
                      <Trash2Icon className="size-4" />
                      {t("删除")}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}

/**
 * Renders a labeled controlled input field.
 *
 * @param label - The text displayed above the input
 * @param value - The input's current value
 * @param onChange - Called with the updated input value
 * @param placeholder - Optional placeholder text
 * @param type - The input type
 * @param required - Whether the input requires a value
 */
function Field({
  label,
  value,
  onChange,
  placeholder,
  type = "text",
  required,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  type?: string
  required?: boolean
}) {
  return (
    <label className="grid gap-1 text-sm">
      <span>{label}</span>
      <Input
        type={type}
        value={value}
        placeholder={placeholder}
        required={required}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  )
}

/**
 * Renders a centered message for an empty content area.
 *
 * @param text - The message to display
 */
function EmptyState({ text }: { text: string }) {
  return (
    <div className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">
      {text}
    </div>
  )
}
