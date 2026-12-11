import type { McpSourceCreatePayload, McpTransport } from "@/lib/api/tools"
import type { McpOAuthConfiguration } from "@/lib/api/mcp"

export type McpForm = {
  name: string
  transport: McpTransport
  url: string
  bearerToken: string
  oauth?: McpOAuthConfiguration
}

export const EMPTY_MCP_FORM: McpForm = {
  name: "",
  transport: "streamable_http",
  url: "",
  bearerToken: "",
}

/**
 * Determines whether a hostname is a valid IPv4 address in a private or local-use range.
 *
 * @param hostname - The hostname to evaluate
 * @returns `true` if the hostname is a valid IPv4 address in a private or local-use range, `false` otherwise
 */
function isPrivateIpv4(hostname: string) {
  const octets = hostname.split(".").map(Number)
  if (
    octets.length !== 4 ||
    octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)
  ) {
    return false
  }
  const [first, second] = octets
  return (
    first === 10 ||
    first === 127 ||
    first === 0 ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168)
  )
}

/**
 * Determines whether a URL targets a private or local network address.
 *
 * @param value - The URL to inspect
 * @returns `true` if the URL has a private or local hostname or IP address, `false` for invalid or public URLs
 */
export function isPrivateMcpUrl(value: string) {
  let hostname: string
  try {
    hostname = new URL(value).hostname.toLowerCase().replace(/^\[|\]$/g, "")
  } catch {
    return false
  }
  const mappedIpv4 = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(hostname)
  if (mappedIpv4) {
    const high = Number.parseInt(mappedIpv4[1], 16)
    const low = Number.parseInt(mappedIpv4[2], 16)
    return isPrivateIpv4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`)
  }
  const isIpv6 = hostname.includes(":")

  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname === "0.0.0.0" ||
    hostname === "::" ||
    hostname === "::1" ||
    (isIpv6 &&
      (hostname.startsWith("fc") ||
        hostname.startsWith("fd") ||
        /^fe[89ab]/.test(hostname)))
  ) {
    return true
  }

  return isPrivateIpv4(hostname)
}

/**
 * Builds an MCP server creation payload from form values.
 *
 * @param form - The MCP server form data to validate and convert
 * @returns The creation payload, or `null` if required values are missing or invalid
 */
export function buildMcpServerCreatePayload(
  form: McpForm
): McpSourceCreatePayload | null {
  const name = form.name.trim()
  if (!name) return null
  const url = form.url.trim()
  if (!url) return null
  const bearerToken = form.bearerToken.trim()
  if (
    form.oauth &&
    (!form.oauth.client_id.trim() ||
      !form.oauth.authorization_endpoint.trim() ||
      !form.oauth.token_endpoint.trim() ||
      !form.oauth.revocation_endpoint.trim() ||
      (form.oauth.client_auth_method !== "none" && !form.oauth.client_secret))
  )
    return null
  return {
    name,
    transport: form.transport,
    url,
    ...(form.oauth
      ? { oauth: form.oauth }
      : { bearer_token: bearerToken || undefined }),
  }
}
