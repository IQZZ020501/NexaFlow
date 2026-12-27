import { createUuid } from "@/lib/uuid"

export const MAX_AGENT_FILE_BYTES = 5 * 1024 * 1024

export function isPastedTextFile(name: string, type: string, size: number) {
  return (
    type?.split(";")[0].toLowerCase() === "text/plain" &&
    size > 0 &&
    size <= MAX_AGENT_FILE_BYTES &&
    /^pasted-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.txt$/.test(
      name
    )
  )
}

export function isPastedTextUpload(file: File) {
  return isPastedTextFile(agentUploadPath(file), file.type, file.size)
}

export function pastedTextFile(text: string, available: number) {
  // The textarea's maxLength counts UTF-16 units. Count code points for the
  // paste threshold so emoji don't become attachments twice as quickly.
  if (!text || (text.length <= available && Array.from(text).length <= 2000)) {
    return null
  }
  return new File([text], `pasted-${createUuid()}.txt`, { type: "text/plain" })
}

const relativePaths = new WeakMap<File, string>()
const ignoredParts = new Set([
  ".git",
  ".venv",
  "venv",
  "node_modules",
  "__pycache__",
  ".cache",
  ".nexaflow",
  "__MACOSX",
  ".DS_Store",
])

export function agentUploadPath(file: File) {
  return relativePaths.get(file) || file.webkitRelativePath || file.name
}

export function isTextOnlyUpload(path: string, size: number) {
  return (
    size > MAX_AGENT_FILE_BYTES &&
    !path.includes("/") &&
    !path.toLowerCase().endsWith(".zip")
  )
}

export function isAgentUploadFile(file: File) {
  return !agentUploadPath(file)
    .split("/")
    .some((part) => ignoredParts.has(part))
}

export function agentUploadForm(files: File[]) {
  const body = new FormData()
  files.forEach((file) => body.append("files", file, agentUploadPath(file)))
  return body
}

export async function droppedAgentFiles(
  dataTransfer: DataTransfer
): Promise<File[]> {
  const items = Array.from(dataTransfer.items ?? []).filter(
    (item) => item.kind === "file"
  )
  const entries = items
    .map((item) => item.webkitGetAsEntry?.())
    .filter((entry): entry is FileSystemEntry => !!entry)
  if (!entries.length) {
    const files = Array.from(dataTransfer.files)
    return (
      files.length
        ? files
        : items
            .map((item) => item.getAsFile())
            .filter((file): file is File => file !== null)
    ).filter(isAgentUploadFile)
  }
  const files: File[] = []
  async function read(entry: FileSystemEntry, parent = "") {
    if (ignoredParts.has(entry.name)) return
    const path = parent + entry.name
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) =>
        (entry as FileSystemFileEntry).file(resolve, reject)
      )
      relativePaths.set(file, path)
      files.push(file)
      return
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader()
    let children: FileSystemEntry[]
    do {
      children = await new Promise<FileSystemEntry[]>((resolve, reject) =>
        reader.readEntries(resolve, reject)
      )
      for (const child of children) await read(child, path + "/")
    } while (children.length)
  }
  for (const entry of entries) await read(entry)
  return files
}
