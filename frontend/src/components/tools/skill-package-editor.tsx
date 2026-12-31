"use client"

import * as React from "react"
import {
  ChevronRightIcon,
  FileTextIcon,
  FolderIcon,
  PanelLeftIcon,
  PlusIcon,
} from "lucide-react"

import { useConfirmDialog } from "@/components/app/confirm-dialog"
import { formatBytes } from "@/components/knowledge/status-labels"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { useLanguage } from "@/contexts/language-provider"
import { PHONE_LIST_QUERY, useMediaQuery } from "@/lib/use-media-query"
import { SkillFilePreview } from "./skill-file-preview"
import {
  attachmentBytes,
  attachmentIssue,
  encodeAttachment,
  SKILL_MARKDOWN,
  type SkillFiles,
} from "./skill-files"

function FileList({
  paths,
  prefix = "",
  selected,
  onSelect,
}: {
  paths: string[]
  prefix?: string
  selected: string
  onSelect: (path: string) => void
}) {
  const folders = new Map<string, string[]>()
  const leaves: string[] = []
  for (const path of paths) {
    const slash = path.indexOf("/", prefix.length)
    if (slash < 0) leaves.push(path)
    else {
      const name = path.slice(prefix.length, slash)
      if (!folders.has(name)) folders.set(name, [])
      folders.get(name)!.push(path)
    }
  }
  return (
    <ul className="space-y-0.5 text-sm">
      {leaves.map((path) => (
        <li key={path}>
          <button
            type="button"
            title={path}
            aria-label={path}
            aria-current={path === selected ? "true" : undefined}
            className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-current:bg-accent aria-current:font-medium aria-current:text-accent-foreground"
            onClick={() => onSelect(path)}
          >
            <FileTextIcon className="size-4 shrink-0 text-muted-foreground" />
            <span className="truncate">{path.slice(prefix.length)}</span>
          </button>
        </li>
      ))}
      {[...folders].map(([name, files]) => (
        <li key={name + "/"}>
          <details open className="open:[&>summary>svg:first-child]:rotate-90">
            <summary
              title={name}
              className="flex cursor-pointer list-none items-center gap-1.5 rounded-md px-1 py-2 text-muted-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <ChevronRightIcon className="size-3.5 shrink-0" />
              <FolderIcon className="size-4 shrink-0" />
              <span className="truncate">{name}</span>
            </summary>
            <div className="pl-3">
              <FileList
                paths={files}
                prefix={prefix + name + "/"}
                selected={selected}
                onSelect={onSelect}
              />
            </div>
          </details>
        </li>
      ))}
    </ul>
  )
}

function AttachmentDialog({
  file,
  replacePath,
  files,
  onApply,
  onClose,
}: {
  file: File
  replacePath?: string
  files: SkillFiles
  onApply: (path: string, data: string) => void
  onClose: () => void
}) {
  const { t } = useLanguage()
  const [path, setPath] = React.useState(replacePath ?? file.name)
  const [busy, setBusy] = React.useState(false)
  const [failed, setFailed] = React.useState(false)
  const issue = attachmentIssue(files, path, file.size, !!replacePath)
  async function apply() {
    if (busy || issue) return
    setBusy(true)
    try {
      onApply(path, await encodeAttachment(file))
    } catch {
      setFailed(true)
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t(replacePath ? "替换文件" : "添加文件")}</DialogTitle>
          <DialogDescription className="break-all">
            {file.name} · {formatBytes(file.size)}
          </DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel htmlFor="skill-path">{t("包内路径")}</FieldLabel>
          <Input
            id="skill-path"
            value={path}
            readOnly={!!replacePath}
            disabled={busy}
            onChange={(event) => setPath(event.target.value)}
          />
          {!replacePath && (
            <p className="text-xs text-muted-foreground">
              {t("可填写相对路径，例如 scripts/main.py")}
            </p>
          )}
        </Field>
        {(issue || failed) && (
          <p role="alert" className="text-sm text-destructive">
            {t(issue ?? "无法读取该文件。")}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            {t("取消")}
          </Button>
          <Button disabled={busy || !!issue} onClick={() => void apply()}>
            {t(replacePath ? "替换文件" : "添加")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function SkillPackageEditor({
  files,
  onChange,
  busy,
  readOnly,
  children,
  actions,
}: {
  files: SkillFiles
  onChange: (files: SkillFiles) => void
  busy: boolean
  readOnly: boolean
  children: React.ReactNode
  actions?: React.ReactNode
}) {
  const { t } = useLanguage()
  const mobile = useMediaQuery(PHONE_LIST_QUERY)
  const [confirm, confirmation] = useConfirmDialog()
  const [selected, setSelected] = React.useState(SKILL_MARKDOWN)
  const [previewVersion, setPreviewVersion] = React.useState(0)
  const [expanded, setExpanded] = React.useState<boolean>()
  const [pending, setPending] = React.useState<{
    file: File
    replacePath?: string
  }>()
  const picker = React.useRef<HTMLInputElement>(null)
  const replacePath = React.useRef<string | undefined>(undefined)
  const paths = [
    SKILL_MARKDOWN,
    ...Object.keys(files)
      .filter((path) => path !== SKILL_MARKDOWN)
      .sort(),
  ]
  const visible = expanded ?? (!mobile && paths.length > 1)
  function choose(path?: string) {
    replacePath.current = path
    picker.current?.click()
  }
  function select(path: string) {
    setSelected(path)
    if (mobile) setExpanded(false)
  }
  async function remove() {
    if (
      readOnly ||
      busy ||
      selected === SKILL_MARKDOWN ||
      !(await confirm({
        description: t("从技能包移除“{path}”？保存后生效。", {
          path: selected,
        }),
        destructive: true,
        confirmLabel: t("删除"),
      }))
    )
      return
    const next = { ...files }
    delete next[selected]
    onChange(next)
    select(SKILL_MARKDOWN)
  }
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2 sm:px-6">
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={visible}
          onClick={() => setExpanded(!visible)}
        >
          <PanelLeftIcon />
          {t("包文件")} ({paths.length})
        </Button>
        {paths.length > 1 && (
          <span className="text-xs text-muted-foreground">
            {t("附件 {size}", { size: formatBytes(attachmentBytes(files)) })}
          </span>
        )}
        <div className="ml-auto flex flex-wrap gap-1">
          {!readOnly && (
            <>
              <input
                ref={picker}
                type="file"
                hidden
                aria-label={t("选择附件文件")}
                disabled={busy}
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  event.target.value = ""
                  if (file)
                    setPending({ file, replacePath: replacePath.current })
                }}
              />
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => choose()}
              >
                <PlusIcon />
                {t("添加文件")}
              </Button>
            </>
          )}
          {actions}
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {visible && (
          <nav
            className="max-h-[min(35dvh,50%)] shrink-0 overflow-auto overscroll-contain border-b bg-muted/20 p-3 md:max-h-none md:w-60 md:border-r md:border-b-0"
            aria-label={t("包文件")}
          >
            <FileList paths={paths} selected={selected} onSelect={select} />
          </nav>
        )}
        <div
          key={selected}
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overscroll-contain p-4 sm:p-6"
        >
          {selected === SKILL_MARKDOWN ? (
            children
          ) : (
            <SkillFilePreview
              key={previewVersion}
              path={selected}
              encoded={files[selected]}
              readOnly={readOnly}
              busy={busy}
              onReplace={() => choose(selected)}
              onDelete={() => void remove()}
            />
          )}
        </div>
      </div>
      {pending && (
        <AttachmentDialog
          {...pending}
          files={files}
          onClose={() => setPending(undefined)}
          onApply={(path, data) => {
            onChange({ ...files, [path]: data })
            setPreviewVersion((value) => value + 1)
            select(path)
            setExpanded(!mobile)
            setPending(undefined)
          }}
        />
      )}
      {confirmation}
    </>
  )
}
