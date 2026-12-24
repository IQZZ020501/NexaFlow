"use client"

import type { Dispatch, SetStateAction } from "react"

import { ResourceFolderPickerDialog } from "@/components/resource-folders/resource-folder-picker-dialog"
import { ResourceFolderTree } from "@/components/resource-folders/resource-folder-tree"
import type { ResourceFoldersState } from "@/components/resource-folders/use-resource-folders"
import type { User } from "@/lib/api/auth"

type FolderResource = { id: string; folder_id?: string | null }

type FolderControlsProps<T extends FolderResource> = {
  state: ResourceFoldersState
  setResources: Dispatch<SetStateAction<T[]>>
}

export function ResourceFolderSidebar<T extends FolderResource>({
  state,
  user,
  setResources,
}: FolderControlsProps<T> & {
  user: Pick<User, "id" | "is_global_admin">
}) {
  return (
    <ResourceFolderTree
      folders={state.folders}
      selectedFolderId={state.selectedFolderId}
      canManageAllFolders={user.is_global_admin}
      currentUserId={user.id}
      isLoading={state.isLoading}
      onSelect={state.setSelectedFolderId}
      onCreate={state.create}
      onRename={state.rename}
      onDelete={state.remove}
      onFolderDeleted={(folderId, parentId) =>
        setResources((current) =>
          current.map((item) =>
            item.folder_id === folderId
              ? { ...item, folder_id: parentId }
              : item
          )
        )
      }
    />
  )
}

export type ResourceMoveTarget = FolderResource | "batch" | null

export function ResourceMoveDialog<T extends FolderResource>({
  state,
  setResources,
  target,
  selectedIds,
  movableIds,
  onClose,
  onMoved,
  onBatchMoved,
}: FolderControlsProps<T> & {
  target: ResourceMoveTarget
  selectedIds: string[]
  movableIds: string[]
  onClose: () => void
  onMoved?: (id: string) => void
  onBatchMoved: () => void
}) {
  if (!target) return null

  return (
    <ResourceFolderPickerDialog
      open
      folders={state.folders}
      currentFolderId={
        target === "batch" ? state.selectedFolderId : (target.folder_id ?? null)
      }
      onOpenChange={(open) => !open && onClose()}
      onMove={async (folderId) => {
        let ids: string[]
        if (target === "batch") {
          const allowed = new Set(movableIds)
          ids = selectedIds.filter((id) => allowed.has(id))
          await state.moveMany(ids, folderId)
        } else {
          ids = [target.id]
          await state.move(target.id, folderId)
        }
        const moved = new Set(ids)
        setResources((current) =>
          current.map((item) =>
            moved.has(item.id) ? { ...item, folder_id: folderId } : item
          )
        )
        if (target === "batch") onBatchMoved()
        else onMoved?.(target.id)
      }}
    />
  )
}
