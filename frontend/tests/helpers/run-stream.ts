export function sseFrame(event: unknown): string {
  const type =
    event && typeof event === "object" && "type" in event
      ? event.type
      : "message"
  return `event: ${type}\ndata: ${JSON.stringify(event)}\n\n`
}

export function sseStreamResponse(body: BodyInit | null): Response {
  return new Response(body, {
    headers: { "Content-Type": "text/event-stream" },
  })
}

export function sseResponse(events: readonly unknown[]): Response {
  return sseStreamResponse(events.map(sseFrame).join(""))
}
