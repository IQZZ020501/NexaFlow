import { FileSpreadsheetIcon, FileImageIcon, FileCodeIcon, FileBadgeIcon, PresentationIcon, FileTextIcon, FileQuestionMarkIcon, FileTypeIcon, FileArchiveIcon, type LucideIcon } from "lucide-react"
const DOCUMENT_FILE_ICONS: Record<string, LucideIcon> = {
  ".pdf": FileBadgeIcon,
  ".docx": FileTypeIcon,
  ".txt": FileTextIcon,
  ".md": FileCodeIcon,
  ".markdown": FileCodeIcon,
  ".pptx": PresentationIcon,
  ".xlsx": FileSpreadsheetIcon,
  ".xls": FileSpreadsheetIcon,
  ".csv": FileSpreadsheetIcon,
  ".html": FileTextIcon,
  ".xml": FileTextIcon,
  ".json": FileTextIcon,
  ".ipynb": FileTextIcon,
  ".epub": FileTextIcon,
  ".zip": FileArchiveIcon,
  ".png": FileImageIcon,
  ".jpg": FileImageIcon,
  ".jpeg": FileImageIcon,
  ".webp": FileImageIcon,
}

const DOCUMENT_FILE_ICON_COLORS: Record<string, string> = {
  ".pdf": "!text-red-600 dark:!text-red-400",
  ".docx": "!text-blue-600 dark:!text-blue-400",
  ".pptx": "!text-orange-600 dark:!text-orange-400",
  ".xlsx": "!text-emerald-600 dark:!text-emerald-400",
  ".xls": "!text-emerald-600 dark:!text-emerald-400",
  ".csv": "!text-emerald-600 dark:!text-emerald-400",
  ".md": "!text-sky-600 dark:!text-sky-400",
  ".markdown": "!text-sky-600 dark:!text-sky-400",
  ".zip": "!text-amber-600 dark:!text-amber-400",
  ".png": "!text-violet-600 dark:!text-violet-400",
  ".jpg": "!text-violet-600 dark:!text-violet-400",
  ".jpeg": "!text-violet-600 dark:!text-violet-400",
  ".webp": "!text-violet-600 dark:!text-violet-400",
}

/**
 * Extracts the lowercase extension from a filename.
 *
 * @param filename - The filename to inspect
 * @returns The extension beginning with `.`, or an empty string when the filename has no period
 */
function documentFileExtension(filename: string) {
  return filename.includes(".")
    ? filename.slice(filename.lastIndexOf(".")).toLowerCase()
    : ""
}

/**
 * Selects the icon associated with a document filename.
 *
 * @param filename - The document filename
 * @returns The icon mapped to the filename's extension, or the unknown-file icon when no mapping exists
 */
export function getDocumentFileIcon(filename: string): LucideIcon {
  const extension = documentFileExtension(filename)
  return DOCUMENT_FILE_ICONS[extension] ?? FileQuestionMarkIcon
}

/**
 * Gets the color classes associated with a document filename's extension.
 *
 * @param filename - The document filename
 * @returns The extension-specific color classes, or the muted foreground color for unsupported extensions
 */
export function getDocumentFileIconColor(filename: string) {
  return (
    DOCUMENT_FILE_ICON_COLORS[documentFileExtension(filename)] ??
    "!text-muted-foreground"
  )
}
