import type { EmbedSession } from "@/lib/api/embed-chat"
import { ApiError } from "@/lib/api-client"

/** Only a NexaFlow popup may return a scoped session to its own chat frame. */
export function authorizeEmbed(applicationId: string, origin: string) {
  return new Promise<EmbedSession>((resolve, reject) => {
    const url = new URL(
      `/embed-auth/${encodeURIComponent(applicationId)}`,
      window.location.origin
    )
    url.searchParams.set("origin", origin)
    const popup = window.open(url.href, "_blank", "popup,width=520,height=720")
    if (!popup) {
      reject(new Error("Login window unavailable"))
      return
    }
    function cleanup() {
      window.removeEventListener("message", receive)
      window.clearInterval(timer)
    }
    function receive(event: MessageEvent) {
      if (
        event.source !== popup ||
        event.origin !== window.location.origin ||
        event.data?.type !== "nexaflow:embed-login" ||
        event.data.applicationId !== applicationId
      )
        return
      cleanup()
      popup?.close()
      if (
        event.data.session?.profile?.id === applicationId &&
        event.data.session.token
      ) {
        resolve(event.data.session)
      } else {
        reject(new ApiError(event.data.status || 403, "Access denied."))
      }
    }
    const deadline = Date.now() + 5 * 60_000
    const timer = window.setInterval(() => {
      if (popup.closed || Date.now() >= deadline) {
        cleanup()
        reject(new Error("Login window expired"))
      }
    }, 500)
    window.addEventListener("message", receive)
  })
}
