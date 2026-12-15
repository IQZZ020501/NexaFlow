import { MAX_LIST_PAGES, listQuery, request, type AccessToken } from "@/lib/api-client"
import type { User } from "@/lib/api/auth"
import type { McpOAuthConfiguration } from "@/lib/api/mcp"

export type ToolKind = "builtin" | "mcp" | "integration"

export type ToolRef = {
  tool_id: string
  version_id: string
}

export type ToolSourceSummary = {
  id: string
  name: string
  kind: ToolKind
  transport: McpTransport | "stdio" | null
}

export type ToolSourceDetail = ToolSourceSummary & {
  mcp_server_id?: string | null
  auth_mode?: "bearer" | "oauth"
  workspace_id: string
  status: "active" | "disabled" | string
  url: string | null
  has_bearer_token: boolean
  bearer_token_hint: string | null
  last_error: string | null
  created_by_user_id: string
  created_at: string
  updated_at: string
  tool_count: number
}

export type McpTransport = "streamable_http" | "sse"

export type McpSourceCreatePayload = {
  name: string
  transport: McpTransport
  url: string
  bearer_token?: string
  oauth?: McpOAuthConfiguration
}

export type ToolSummary = {
  id: string
  workspace_id: string
  folder_id?: string | null
  kind: ToolKind
  function_name: string
  display_name: string
  description: string
  current_version_id: string | null
  status: string
  availability: "available" | "unavailable"
  policy_mode?: ToolPolicyMode | null
  allowed_access_sources?: string[] | null
  source: ToolSourceSummary
  created_by_user_id: string | null
  created_at?: string
  updated_at?: string
  permission: "owner" | "admin" | "view" | "use" | null
  can_view: boolean
  can_use: boolean
  can_manage: boolean
}

export type ToolDetail = ToolSummary & {
  version_id: string | null
  revision: number | null
  input_schema: Record<string, unknown> | null
  output_schema: Record<string, unknown> | null
  approval: "auto" | "each_call" | "disabled" | null
  effect: "pure" | "external_read" | "external_write" | "unknown" | null
  workflow_callable: boolean
  parallel_safe: boolean
}

export type ToolPermission = {
  user: User
  permission: "view" | "use"
}

type ToolSourceGrant = ToolPermission["permission"] | "none"

export type ToolSourcePermission = {
  permission: ToolSourceGrant | "mixed"
  tool_ids: string[]
}

export type ToolPolicyMode = "approval_required" | "read_only" | "disabled"

/**
 * Builds the workspace-scoped API path for tool operations.
 *
 * @param workspaceId - The workspace identifier
 * @param suffix - An optional path suffix
 * @returns The workspace tool API path
 */
function toolsPath(workspaceId: string, suffix = "") {
  return `/api/v1/workspaces/${workspaceId}/tools${suffix}`
}

/**
 * Builds the workspace-scoped API path for tool sources.
 *
 * @param workspaceId - The workspace identifier
 * @param suffix - An optional path suffix
 * @returns The tool-sources API path
 */
function toolSourcesPath(workspaceId: string, suffix = "") {
  return `/api/v1/workspaces/${workspaceId}/tool-sources${suffix}`
}

/**
 * Retrieves a page of tools for a workspace.
 *
 * @param options - Optional pagination settings.
 * @returns The requested page of tool summaries.
 */
export function listTools(
  token: AccessToken,
  workspaceId: string,
  options: { limit?: number; offset?: number } = {}
) {
  return request<ToolSummary[]>(
    `${toolsPath(workspaceId)}${listQuery(options)}`,
    { token }
  )
}

const TOOL_PAGE_SIZE = 200

/**
 * Retrieves all tools available in a workspace.
 *
 * @returns The complete list of tools in the workspace
 */
export async function listAllTools(token: AccessToken, workspaceId: string) {
  const tools: ToolSummary[] = []
  let offset = 0

  for (let pageIndex = 0; pageIndex < MAX_LIST_PAGES; pageIndex++) {
    const page = await listTools(token, workspaceId, {
      limit: TOOL_PAGE_SIZE,
      offset,
    })
    tools.push(...page)
    if (page.length < TOOL_PAGE_SIZE) return tools
    offset += page.length
  }
  throw new Error("The list exceeds the supported page limit.")
}

/**
 * Retrieves detailed information about a workspace tool.
 *
 * @param token - Authentication token for the request
 * @param workspaceId - Workspace containing the tool
 * @param toolId - The identifier of the tool to retrieve
 * @returns The tool details
 */
export function getTool(token: AccessToken, workspaceId: string, toolId: string) {
  return request<ToolDetail>(toolsPath(workspaceId, `/${toolId}`), { token })
}

/**
 * Retrieves a paginated list of tool sources for a workspace.
 *
 * @param token - Authentication token for the request
 * @param workspaceId - Workspace containing the tool sources
 * @param options - Optional pagination settings.
 * @returns The matching tool source details.
 */
export function listToolSources(
  token: AccessToken,
  workspaceId: string,
  options: { limit?: number; offset?: number } = {}
) {
  return request<ToolSourceDetail[]>(
    `${toolSourcesPath(workspaceId)}${listQuery(options)}`,
    { token }
  )
}

/**
 * Retrieves all tool sources in a workspace.
 *
 * @returns The complete list of tool source details.
 */
export async function listAllToolSources(token: AccessToken, workspaceId: string) {
  const sources: ToolSourceDetail[] = []
  let offset = 0

  for (let pageIndex = 0; pageIndex < MAX_LIST_PAGES; pageIndex++) {
    const page = await listToolSources(token, workspaceId, {
      limit: TOOL_PAGE_SIZE,
      offset,
    })
    sources.push(...page)
    if (page.length < TOOL_PAGE_SIZE) return sources
    offset += page.length
  }
  throw new Error("The list exceeds the supported page limit.")
}

/**
 * Creates an MCP tool source for a workspace.
 *
 * @param payload - The MCP source configuration and connection details.
 * @returns Details of the created MCP tool source.
 */
export function createMcpSource(
  token: AccessToken,
  workspaceId: string,
  payload: McpSourceCreatePayload
) {
  return request<ToolSourceDetail>(toolSourcesPath(workspaceId, "/mcp"), {
    method: "POST",
    token,
    body: JSON.stringify(payload),
  })
}

/**
 * Refreshes an MCP tool source and retrieves its updated details.
 *
 * @param sourceId - The identifier of the tool source to refresh
 * @returns The refreshed tool source details
 */
export function refreshToolSource(
  token: AccessToken,
  workspaceId: string,
  sourceId: string
) {
  return request<ToolSourceDetail>(
    toolSourcesPath(workspaceId, `/${sourceId}/refresh`),
    { method: "POST", token }
  )
}

/**
 * Enables or disables an MCP tool source.
 *
 * @param sourceId - The identifier of the tool source to update
 * @param enabled - Whether the tool source should be enabled
 * @returns The updated tool source details
 */
export function setToolSourceEnabled(
  token: AccessToken,
  workspaceId: string,
  sourceId: string,
  enabled: boolean
) {
  return request<ToolSourceDetail>(
    toolSourcesPath(
      workspaceId,
      `/${sourceId}/${enabled ? "enable" : "disable"}`
    ),
    { method: "POST", token }
  )
}

/**
 * Deletes a tool source from a workspace.
 *
 * @param token - Authentication token for the request
 * @param workspaceId - Workspace containing the tool source
 * @param sourceId - Identifier of the tool source to delete
 */
export function deleteToolSource(
  token: AccessToken,
  workspaceId: string,
  sourceId: string
) {
  return request<void>(toolSourcesPath(workspaceId, `/${sourceId}`), {
    method: "DELETE",
    token,
  })
}

export function getToolSourcePermission(
  token: AccessToken,
  workspaceId: string,
  sourceId: string,
  userId: string
) {
  return request<ToolSourcePermission>(
    toolSourcesPath(workspaceId, `/${sourceId}/permissions/${userId}`),
    { token }
  )
}

export function setToolSourcePermission(
  token: AccessToken,
  workspaceId: string,
  sourceId: string,
  userId: string,
  permission: ToolSourceGrant,
  toolIds: string[]
) {
  return request<void>(
    toolSourcesPath(workspaceId, `/${sourceId}/permissions/${userId}`),
    {
      method: "PUT",
      token,
      body: JSON.stringify({ permission, tool_ids: toolIds }),
    }
  )
}

/**
 * Lists users who have permission to access a tool.
 *
 * @param toolId - The identifier of the tool whose permissions are listed
 * @param options - Pagination options for limiting and offsetting the results
 * @returns The tool's user permissions
 */
export function listToolPermissions(
  token: AccessToken,
  workspaceId: string,
  toolId: string,
  options: { limit?: number; offset?: number } = {}
) {
  return request<ToolPermission[]>(
    `${toolsPath(workspaceId, `/${toolId}/permissions`)}${listQuery(options)}`,
    { token }
  )
}

/**
 * Retrieves all user permissions for a tool across paginated results.
 *
 * @param toolId - The identifier of the tool whose permissions are retrieved
 * @returns The complete list of user permissions for the tool
 */
export async function listAllToolPermissions(
  token: AccessToken,
  workspaceId: string,
  toolId: string
) {
  const permissions: ToolPermission[] = []
  let offset = 0

  for (let pageIndex = 0; pageIndex < MAX_LIST_PAGES; pageIndex++) {
    const page = await listToolPermissions(token, workspaceId, toolId, {
      limit: TOOL_PAGE_SIZE,
      offset,
    })
    permissions.push(...page)
    if (page.length < TOOL_PAGE_SIZE) return permissions
    offset += page.length
  }
  throw new Error("The list exceeds the supported page limit.")
}

/**
 * Assigns a permission level to a user for a tool.
 *
 * @param permission - The access level to assign: `view` or `use`
 * @returns The assigned tool permission
 */
export function setToolPermission(
  token: AccessToken,
  workspaceId: string,
  toolId: string,
  userId: string,
  permission: "view" | "use"
) {
  return request<ToolPermission>(
    toolsPath(workspaceId, `/${toolId}/permissions/${userId}`),
    {
      method: "PUT",
      token,
      body: JSON.stringify({ permission }),
    }
  )
}

/**
 * Removes a user's permission to access a tool.
 *
 * @param userId - The user whose tool permission is removed
 */
export function revokeToolPermission(
  token: AccessToken,
  workspaceId: string,
  toolId: string,
  userId: string
) {
  return request<void>(
    toolsPath(workspaceId, `/${toolId}/permissions/${userId}`),
    { method: "DELETE", token }
  )
}
