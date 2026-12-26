import { fileIconName } from "@/lib/file-icons"
import { cn } from "@/lib/utils"

export function FileIcon({
  filename,
  contentType,
  project,
  className,
}: {
  filename: string
  contentType?: string
  project?: boolean
  className?: string
}) {
  const icon = fileIconName(filename, { contentType, project })
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      className={cn("size-5 shrink-0 scheme-light dark:scheme-dark", className)}
    >
      <use href={`/file-icons.svg#${icon}`} />
    </svg>
  )
}
