import type { AppType } from "@/lib/api/agents"
import { request } from "@/lib/api-client"

type ApplicationModel = {
  id: string
  name: string
  application_type: AppType
}

/** A published application's key is independent of the viewer's browser session. */
export async function getApplicationModel(
  id: string,
  type: AppType,
  apiKey: string
) {
  const model = await request<ApplicationModel>(
    `/v1/models/${encodeURIComponent(id)}`,
    { headers: { Authorization: `Bearer ${apiKey}` }, credentials: "omit" }
  )
  if (
    model?.id !== id ||
    model.application_type !== type ||
    typeof model.name !== "string" ||
    !model.name.trim()
  ) {
    throw new Error("Unexpected application model")
  }
  return model
}
