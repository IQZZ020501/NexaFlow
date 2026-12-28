// Empty by default: the Next.js dev server proxies /api to the FastAPI
// backend. Set NEXT_PUBLIC_API_BASE_URL to point at the API for split hosting.
const API_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL ?? ""
export const MAX_LIST_PAGES = 100

export type AccessToken = string | (() => string)

export type RequestOptions = RequestInit & { token?: AccessToken }

type ApiSession = {
  getToken: () => string
  refresh: () => Promise<void>
}

let apiSession: ApiSession | undefined

/** Registers the browser session and shares one refresh with all its callers. */
export function bindApiSession(
  getToken: () => string,
  renew: (signal: AbortSignal) => Promise<void>
) {
  const controller = new AbortController()
  let pending: Promise<void> | undefined
  const session: ApiSession = {
    getToken,
    refresh: () =>
      (pending ??= Promise.resolve()
        .then(() => {
          controller.signal.throwIfAborted()
          return renew(controller.signal)
        })
        .finally(() => {
          pending = undefined
        })),
  }
  apiSession = session
  return {
    refresh: session.refresh,
    dispose() {
      if (apiSession === session) apiSession = undefined
      controller.abort()
    },
  }
}

export type ApiValidationIssue = { loc: Array<string | number>; msg: string }

export class ApiError extends Error {
  status: number

  constructor(
    status: number,
    message: string,
    readonly validationIssues: ApiValidationIssue[] = []
  ) {
    super(message)
    this.name = "ApiError"
    this.status = status
  }
}

export function responseError(status: number, payload: unknown, fallback: string) {
  const detail =
    payload && typeof payload === "object" && "detail" in payload
      ? payload.detail
      : null
  const issues = Array.isArray(detail)
    ? detail.flatMap((item) =>
        item &&
        typeof item === "object" &&
        typeof item.msg === "string" &&
        Array.isArray(item.loc)
          ? [
              {
                loc: item.loc.filter(
                  (part: unknown) =>
                    typeof part === "string" || typeof part === "number"
                ),
                msg: item.msg,
              },
            ]
          : []
      )
    : []
  return new ApiError(status, errorMessage(payload, fallback), issues)
}

/**
 * Builds an API URL by prefixing a path with the configured base URL.
 *
 * @param path - The API path to append
 * @returns The complete API URL
 */
export function apiUrl(path: string) {
  return `${API_BASE_URL}${path}`
}

/** Reads the credential at dispatch and retries a session 401 at most once. */
export async function fetchApi(path: string, options: RequestOptions = {}) {
  const { token, ...init } = options
  const accessToken = typeof token === "function" ? token() : token
  const headers = new Headers(init.headers)
  const session = apiSession
  const sessionCredential =
    typeof token === "function"
      ? token === session?.getToken
      : accessToken === session?.getToken()
  const requestUrl = apiUrl(path)
  const send = (bearer?: string) => {
    const requestHeaders = new Headers(headers)
    if (bearer) requestHeaders.set("Authorization", `Bearer ${bearer}`)
    return fetch(requestUrl, {
      ...init,
      credentials: init.credentials ?? "include",
      headers: requestHeaders,
    })
  }
  // A reader retained by an old view must not fall back to cookie-only access.
  if (typeof token === "function" && !accessToken) {
    throw new ApiError(401, "Authentication required.")
  }
  const response = await send(accessToken)
  if (
    response.status !== 401 ||
    !accessToken ||
    !session ||
    apiSession !== session ||
    !sessionCredential ||
    init.body instanceof ReadableStream ||
    init.signal?.aborted
  ) {
    return response
  }

  // A concurrent request may have completed the refresh before this 401 arrived.
  if (session.getToken() === accessToken) {
    try {
      await session.refresh()
    } catch {
      init.signal?.throwIfAborted()
      return response
    }
  }
  init.signal?.throwIfAborted()
  const refreshedToken = session.getToken()
  if (apiSession !== session || !refreshedToken) return response
  void response.body?.cancel().catch(() => undefined)
  return send(refreshedToken)
}

/**
 * Builds a query string from optional pagination parameters.
 *
 * @param options - Pagination values to include in the query string
 * @returns A query string beginning with `?`, or an empty string when no parameters are provided
 */
export function listQuery(options: { limit?: number; offset?: number }): string {
  const params = new URLSearchParams()
  if (options.limit !== undefined) {
    params.set("limit", String(options.limit))
  }
  if (options.offset !== undefined) {
    params.set("offset", String(options.offset))
  }
  const query = params.toString()
  return query ? `?${query}` : ""
}

/**
 * Extracts a readable error message from an API response payload.
 *
 * @param payload - The response payload that may contain error details
 * @param fallback - The message to use when the payload has no readable error
 * @returns The extracted error message or the fallback message
 */
function errorMessage(payload: unknown, fallback: string) {
  if (typeof payload === "string" && payload) {
    return payload
  }

  if (payload && typeof payload === "object" && "detail" in payload) {
    const detail = (payload as { detail: unknown }).detail
    if (typeof detail === "string") {
      return detail
    }

    if (Array.isArray(detail)) {
      return detail
        .map((item) => {
          if (item && typeof item === "object" && "msg" in item) {
            return String((item as { msg: unknown }).msg)
          }

          return String(item)
        })
        .join("; ")
    }
  }

  return fallback
}

/**
 * Sends an API request and parses the successful response.
 *
 * @param path - The API path to request
 * @param options - Request settings, including an optional bearer token
 * @returns The parsed response value, `undefined` for a successful 204 response, or `null` for an empty response body
 * @throws `ApiError` when the response has an unsuccessful HTTP status
 */
export async function request<T>(path: string, options: RequestOptions = {}) {
  const headers = new Headers(options.headers)

  if (
    options.body &&
    !(options.body instanceof FormData) &&
    !headers.has("Content-Type")
  ) {
    headers.set("Content-Type", "application/json")
  }

  const response = await fetchApi(path, { ...options, headers })

  if (response.status === 204) {
    if (!response.ok) {
      throw new ApiError(response.status, response.statusText)
    }

    return undefined as T
  }

  if (!response.ok) {
    const text = await response.text()
    let payload: unknown = text
    try {
      payload = text ? JSON.parse(text) : null
    } catch {
      // Keep the plain response body as the fallback message.
    }
    throw responseError(response.status, payload, response.statusText)
  }

  const text = await response.text()
  return (text ? JSON.parse(text) : null) as T
}

export async function requestPage<T>(path: string, options: RequestOptions = {}) {
  const response = await fetchApi(path, options)
  if (!response.ok) {
    const text = await response.text()
    let payload: unknown = text
    try { payload = text ? JSON.parse(text) : null } catch { /* plain text */ }
    throw responseError(response.status, payload, response.statusText)
  }
  return {
    items: await response.json() as T[],
    total: Number(response.headers.get("X-Total-Count") ?? 0),
  }
}


/**
 * Requests a resource and provides its successful response as a blob.
 *
 * @param path - The API path to request
 * @param options - Request configuration, including an optional bearer token
 * @returns The response body as a `Blob`
 */
export async function requestBlob(
  path: string,
  options: RequestOptions = {},
) {
  const response = await fetchApi(path, options)
  if (!response.ok) {
    const text = await response.text()
    let payload: unknown = text
    try {
      payload = text ? JSON.parse(text) : null
    } catch {
      // Keep the plain response body as the fallback message.
    }
    throw new ApiError(
      response.status,
      errorMessage(payload, response.statusText),
    )
  }
  return response.blob()
}

/**
 * Requests a plain-text resource.
 *
 * @param path - The API path to request
 * @param options - Request configuration, including an optional bearer token
 * @returns The successful response body as text
 */
export async function requestText(
  path: string,
  options: RequestOptions = {},
) {
  const response = await fetchApi(path, options)
  if (!response.ok) {
    const text = await response.text()
    let payload: unknown = text
    try {
      payload = text ? JSON.parse(text) : null
    } catch {
      // Keep the plain response body as the fallback message.
    }
    throw new ApiError(
      response.status,
      errorMessage(payload, response.statusText),
    )
  }
  return response.text()
}
