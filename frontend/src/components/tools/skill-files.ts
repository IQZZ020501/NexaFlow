import type { TranslationKey } from "@/i18n"
import {
  agentUploadPath,
  droppedAgentFiles,
  isAgentUploadFile,
} from "@/lib/agent-upload"

export const SKILL_MARKDOWN = "SKILL.md"
export const MAX_SKILL_BYTES = 2 * 1024 * 1024
const MAX_FILES = 64

export type SkillFiles = Record<string, string>

export function fileBytes(encoded: string) {
  return (
    Math.floor((encoded.length * 3) / 4) -
    (encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0)
  )
}

export function attachmentBytes(files: SkillFiles) {
  return Object.entries(files).reduce(
    (sum, [path, encoded]) =>
      path === SKILL_MARKDOWN ? sum : sum + fileBytes(encoded),
    0
  )
}

function invalidPath(path: string) {
  return (
    Array.from(path).length > 255 ||
    /[:\\]/.test(path) ||
    path.includes("\0") ||
    path.split("/").some((part) => !part || part === "." || part === "..")
  )
}

function conflicts(path: string, paths: Iterable<string>) {
  for (const other of paths) {
    if (
      path === other ||
      path.startsWith(other + "/") ||
      other.startsWith(path + "/")
    )
      return true
  }
  return false
}

export function attachmentIssue(
  files: SkillFiles,
  path: string,
  size: number,
  replace: boolean
): TranslationKey | undefined {
  const paths = new Set([SKILL_MARKDOWN, ...Object.keys(files)])
  if (
    invalidPath(path) ||
    path.split("/").at(-1)?.toLowerCase() === SKILL_MARKDOWN.toLowerCase() ||
    (replace ? !Object.hasOwn(files, path) : conflicts(path, paths))
  ) {
    return "技能包包含重复或不安全的文件路径"
  }
  if (!replace && paths.size >= MAX_FILES)
    return "技能包须为 1 字节至 2 MiB，且不超过 64 个文件"
  const current = replace ? fileBytes(files[path]) : 0
  if (
    attachmentBytes(files) -
      current +
      size +
      fileBytes(files[SKILL_MARKDOWN] ?? "") >
    MAX_SKILL_BYTES
  )
    return "技能包不能超过 2 MiB"
}

export async function encodeAttachment(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ""
  for (let offset = 0; offset < bytes.length; offset += 8192)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
  return btoa(binary)
}

// Keep folder imports on the same server-side inspection path as ZIP uploads.
export async function prepareSkillUpload(source: File[] | DataTransfer) {
  try {
    if (Array.isArray(source)) return await zipSkillFolder(source)
    const files = await droppedAgentFiles(source)
    if (files.length === 1 && !agentUploadPath(files[0]).includes("/"))
      return files[0]
    return await zipSkillFolder(files)
  } catch {
    return "文件夹读取失败，请重试" as const
  }
}

export async function zipSkillFolder(
  files: File[]
): Promise<File | TranslationKey> {
  const entries = new Map<string, File>()
  let total = 0
  for (const file of files) {
    if (!isAgentUploadFile(file)) continue
    const path = agentUploadPath(file)
    if (invalidPath(path) || conflicts(path, entries.keys()))
      return "技能包包含重复或不安全的文件路径"
    total += file.size
    if (total > MAX_SKILL_BYTES) return "技能包不能超过 2 MiB"
    if (entries.size >= MAX_FILES)
      return "技能包须为 1 字节至 2 MiB，且不超过 64 个文件"
    entries.set(path, file)
  }
  const roots = [...entries.keys()].filter(
    (path) => path.split("/").at(-1) === SKILL_MARKDOWN
  )
  if (roots.length !== 1) return "技能包必须包含且仅包含一个 SKILL.md"
  const root = roots[0].slice(0, -SKILL_MARKDOWN.length)
  if ([...entries.keys()].some((path) => !path.startsWith(root)))
    return "技能包包含重复或不安全的文件路径"
  const { default: JSZip } = await import("jszip")
  const zip = new JSZip()
  for (const [path, file] of entries)
    zip.file(path.slice(root.length), await file.arrayBuffer(), {
      createFolders: false,
    })
  const data = await zip.generateAsync({
    type: "arraybuffer",
    compression: "DEFLATE",
  })
  return new File([data], "skill.zip", { type: "application/zip" })
}
