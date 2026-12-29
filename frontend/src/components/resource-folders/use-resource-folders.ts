"use client"

import * as React from "react"

import { canKeepSnapshot } from "@/components/resource-folders/resource-page-cache"
import { useLanguage } from "@/contexts/language-provider"
import { useSession } from "@/contexts/session-context"
import { getErrorMessage } from "@/lib/errors"
import {
  createResourceFolder,
  deleteResourceFolder,
  listResourceFolders,
  moveResourceToFolder,
  moveResourcesToFolder,
  updateResourceFolder,
  type FolderResourceType,
  type ResourceFolder,
} from "@/lib/api/resource-folders"

export function useResourceFolders(
  resourceType: FolderResourceType,
  initial?: { folders: ResourceFolder[]; selectedFolderId: string | null }
) {
  const { t } = useLanguage()
  const { getToken, isAuthenticated, selectedWorkspaceId, notify } = useSession()
  const token = isAuthenticated ? getToken : null
  const [folders, setFolders] = React.useState<ResourceFolder[]>(initial?.folders ?? [])
  const [selectedFolderId, setSelectedFolderId] = React.useState<string | null>(
    initial?.selectedFolderId ?? null
  )
  const revision = React.useRef(0)
  const [isLoading, setIsLoading] = React.useState(false)

  const load = React.useCallback(async () => {
    if (!token || !selectedWorkspaceId) {
      setFolders([])
      setSelectedFolderId(null)
      return
    }
    const request = ++revision.current
    setIsLoading(!initial)
    try {
      const next = await listResourceFolders(token, selectedWorkspaceId, resourceType)
      if (request !== revision.current) return
      setFolders(next)
      setSelectedFolderId((id) => next.some((item) => item.id === id) ? id : null)
    } catch (error) {
      if (request !== revision.current) return
      if (!initial || !canKeepSnapshot(error)) {
        setFolders([])
        setSelectedFolderId(null)
      }
      notify("error", getErrorMessage(error, t))
    } finally {
      if (request === revision.current) setIsLoading(false)
    }
  }, [initial, notify, resourceType, selectedWorkspaceId, t, token])

  React.useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    void load()
    return () => {
      revision.current += 1
    }
  }, [load])

  async function create(name: string, parentId: string | null) {
    if (!token || !selectedWorkspaceId) return
    const folder = await createResourceFolder(token, selectedWorkspaceId, {
      name,
      resource_type: resourceType,
      parent_id: parentId,
    })
    revision.current += 1
    setIsLoading(false)
    setFolders((current) => [...current, folder])
    notify("success", t("文件夹已创建"))
  }

  async function rename(folderId: string, name: string) {
    if (!token || !selectedWorkspaceId) return
    const folder = await updateResourceFolder(
      token,
      selectedWorkspaceId,
      folderId,
      { name }
    )
    revision.current += 1
    setIsLoading(false)
    setFolders((current) =>
      current.map((item) => (item.id === folder.id ? folder : item))
    )
    notify("success", t("文件夹已重命名"))
  }

  async function remove(folderId: string) {
    if (!token || !selectedWorkspaceId) return
    const folder = folders.find((item) => item.id === folderId)
    await deleteResourceFolder(token, selectedWorkspaceId, folderId)
    revision.current += 1
    setIsLoading(false)
    setFolders((current) =>
      current
        .filter((item) => item.id !== folderId)
        .map((item) =>
          item.parent_id === folderId
            ? { ...item, parent_id: folder?.parent_id ?? null }
            : item
        )
    )
    if (selectedFolderId === folderId) {
      setSelectedFolderId(folder?.parent_id ?? null)
    }
    notify("success", t("文件夹已删除"))
    return folder?.parent_id ?? null
  }

  async function move(resourceId: string, folderId: string | null) {
    if (!token || !selectedWorkspaceId) return
    await moveResourceToFolder(token, selectedWorkspaceId, {
      resource_type: resourceType,
      resource_id: resourceId,
      folder_id: folderId,
    })
    notify("success", t("已移动到文件夹"))
  }

  async function moveMany(resourceIds: string[], folderId: string | null) {
    if (!token || !selectedWorkspaceId || !resourceIds.length) return
    await moveResourcesToFolder(token, selectedWorkspaceId, {
      resource_type: resourceType,
      resource_ids: resourceIds,
      folder_id: folderId,
    })
    notify("success", t("已移动到文件夹"))
  }

  /**
   * Root also lists resources filed under folders the viewer cannot see, so a
   * shared resource never disappears from the list.
   */
  const knownFolderIds = React.useMemo(
    () => new Set(folders.map((folder) => folder.id)),
    [folders]
  )
  const isInSelectedFolder = React.useCallback(
    (rawFolderId: string | null | undefined) => {
      const folderId = rawFolderId ?? null
      return selectedFolderId === null
        ? folderId === null || !knownFolderIds.has(folderId)
        : folderId === selectedFolderId
    },
    [knownFolderIds, selectedFolderId]
  )

  return {
    folders,
    selectedFolderId,
    setSelectedFolderId,
    isLoading,
    isInSelectedFolder,
    create,
    rename,
    remove,
    move,
    moveMany,
  }
}

export type ResourceFoldersState = ReturnType<typeof useResourceFolders>
