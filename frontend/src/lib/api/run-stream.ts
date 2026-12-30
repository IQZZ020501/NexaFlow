import { ApiError, responseError } from "@/lib/api-client"

export type RunCursorEvent = {
  type: string
  sequence?: number
  live_sequence?: string
}

type StreamResponseFactory = (
  cursor: number,
  liveCursor: string,
  signal?: AbortSignal
) => Promise<Response>

type ObserveSseStreamOptions = {
  signal?: AbortSignal
  after?: number
  liveAfter?: string
  errorLabel: string
  isTerminal?: (event: RunCursorEvent) => boolean
}

const INITIAL_RECONNECT_DELAY_MS = 250
const MAX_RECONNECT_DELAY_MS = 5_000

function isTerminalHttpError(status: number) {
  return status < 500 && status !== 429
}

/**
 * Waits for the reconnect delay, allowing the wait to be cancelled.
 *
 * @param delayMs - The delay in milliseconds.
 * @param signal - An optional signal that cancels the wait and rejects with its abort reason.
 */
function waitForReconnect(delayMs: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"))
      return
    }
    const onAbort = () => {
      clearTimeout(timeout)
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"))
    }
    const timeout = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, delayMs)
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

/**
 * Consumes an SSE response stream and processes each parsed event.
 *
 * @param isTerminal - Determines whether an event marks the end of observation
 * @returns Whether a terminal event was received
 * @throws Error If the response has no body
 */
export async function consumeSseStream<TEvent extends RunCursorEvent>(
  response: Response,
  onEvent: (event: TEvent) => void,
  isTerminal: (event: TEvent) => boolean
) {
  if (!response.body) {
    throw new Error("Stream did not return a response body.")
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let skipLF = false
  const data: string[] = []
  let terminal = false

  const consumeLine = (line: string) => {
    // The payload includes the event type and both Run cursors. Ignore
    // comments and other SSE fields, including the display name in event:.
    if (line.startsWith("data:")) {
      data.push(line.slice(line[5] === " " ? 6 : 5))
    } else if (line === "data") {
      data.push("")
    } else if (!line && data.length) {
      const payload = data.join("\n")
      data.length = 0
      if (!payload) return
      const event = JSON.parse(payload) as TEvent
      onEvent(event)
      terminal = isTerminal(event)
    }
  }

  try {
    while (!terminal) {
      const { done, value } = await reader.read()
      // Only a blank line dispatches an event. Reconnect from the last
      // handled cursors if the connection ends in the middle of a frame.
      if (done) break
      const chunk = decoder.decode(value, { stream: true })
      if (!chunk) continue
      // A CRLF pair can straddle reads but still counts as one line break.
      buffer += skipLF && chunk.startsWith("\n") ? chunk.slice(1) : chunk
      skipLF = chunk.endsWith("\r")
      const lines = buffer.split(/\r\n|[\r\n]/)
      buffer = lines.pop() ?? ""
      for (const line of lines) {
        consumeLine(line)
        if (terminal) break
      }
    }
    return terminal
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

/**
 * Observes an SSE stream until a terminal event is received or observation is aborted.
 *
 * Reconnects after caught stream-processing failures other than non-retryable HTTP responses,
 * resuming from the latest event cursors and increasing the delay between attempts up to five seconds.
 *
 * @param getResponse - Creates a stream response using the current numeric and live cursors.
 * @param onEvent - Handles each event received from the stream.
 * @throws An error for non-retryable HTTP responses or the abort reason when observation is aborted.
 */
export async function observeSseStream<TEvent extends RunCursorEvent>(
  getResponse: StreamResponseFactory,
  onEvent: (event: TEvent) => void,
  {
    signal,
    after = 0,
    liveAfter = "0-0",
    errorLabel,
    isTerminal = (event) => event.type === "complete" || event.type === "error",
  }: ObserveSseStreamOptions
) {
  let cursor = after
  let liveCursor = liveAfter
  let reconnectDelayMs = INITIAL_RECONNECT_DELAY_MS

  while (!signal?.aborted) {
    try {
      const response = await getResponse(cursor, liveCursor, signal)
      if (!response.ok) {
        if (isTerminalHttpError(response.status)) {
          const payload = await response.json().catch(() => null)
          throw responseError(
            response.status,
            payload && typeof payload === "object" ? payload : null,
            `${errorLabel} failed with status ${response.status}.`
          )
        }
        await waitForReconnect(reconnectDelayMs, signal)
        reconnectDelayMs = Math.min(
          reconnectDelayMs * 2,
          MAX_RECONNECT_DELAY_MS
        )
        continue
      }
      const terminal = await consumeSseStream(
        response,
        (event: TEvent) => {
          onEvent(event)
          // Commit cursors as each event is handled. A later reader.read()
          // failure must not discard the progress of this response.
          if (
            (typeof event.sequence === "number" && event.sequence > cursor) ||
            (typeof event.live_sequence === "string" &&
              event.live_sequence !== liveCursor) ||
            isTerminal(event)
          ) {
            reconnectDelayMs = INITIAL_RECONNECT_DELAY_MS
          }
          if (typeof event.sequence === "number") {
            cursor = Math.max(cursor, event.sequence)
          }
          if (typeof event.live_sequence === "string") {
            liveCursor = event.live_sequence
          }
        },
        isTerminal as (event: TEvent) => boolean
      )
      if (terminal) return
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? error
      if (error instanceof ApiError && isTerminalHttpError(error.status)) {
        throw error
      }
    }
    await waitForReconnect(reconnectDelayMs, signal)
    reconnectDelayMs = Math.min(reconnectDelayMs * 2, MAX_RECONNECT_DELAY_MS)
  }
}
