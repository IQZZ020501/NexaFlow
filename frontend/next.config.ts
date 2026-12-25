import { networkInterfaces } from "node:os"
import type { NextConfig } from "next"

import { hostCsp } from "./src/lib/host-csp"

// Dev proxy target; production deployments route /api through a reverse proxy.
// Use 127.0.0.1, not localhost: the dev backend binds IPv4 only, and Node's
// happy-eyeballs may pick ::1 for `localhost`, making proxied requests fail
// with ECONNRESET/500.
const BACKEND_ORIGIN = process.env.NEXAFLOW_API_PROXY ?? "http://127.0.0.1:8000"
const isDevelopment = process.env.NODE_ENV === "development"

const nextConfig: NextConfig = {
  reactStrictMode: true,
  logging: { incomingRequests: false },
  // Let LAN and VPN access work without maintaining individual development IPs.
  allowedDevOrigins: isDevelopment
    ? Array.from(
        new Set([
          "127.0.0.1",
          "10.*.*.*",
          "192.168.*.*",
          ...Array.from({ length: 16 }, (_, index) => `172.${16 + index}.*.*`),
          ...Object.values(networkInterfaces()).flatMap(
            (addresses) =>
              addresses?.map(({ address, family }) =>
                family === "IPv6" ? `[${address}]` : address
              ) ?? []
          ),
        ])
      )
    : undefined,
  output: "standalone",
  // Repository agent guidance is maintained in the root AGENTS.md.
  agentRules: false,
  // Keep the proxy request-body ceiling aligned with the backend upload limit.
  experimental: {
    optimizePackageImports: ["lucide-react", "recharts"],
    proxyClientMaxBodySize: "100mb",
    proxyTimeout: 120_000,
  },
  async rewrites() {
    return [
      { source: "/api/:path*", destination: `${BACKEND_ORIGIN}/api/:path*` },
      { source: "/v1/:path*", destination: `${BACKEND_ORIGIN}/v1/:path*` },
      ...(isDevelopment
        ? [
            { source: "/docs", destination: `${BACKEND_ORIGIN}/docs` },
            {
              source: "/openapi.json",
              destination: `${BACKEND_ORIGIN}/openapi.json`,
            },
          ]
        : []),
      { source: "/health", destination: `${BACKEND_ORIGIN}/health` },
    ]
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
          { key: "Content-Security-Policy", value: hostCsp() },
        ],
      },
      // Limit microphone permission to first-party Agent chats and previews.
      ...[
        "/chat/:id",
        "/chat/:id/projects/:projectId",
        "/app/apps/:id/settings",
      ].map((source) => ({
        source,
        headers: [
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(self), geolocation=()",
          },
        ],
      })),
      {
        // /embed/[id] receives a per-request frame-ancestors policy from proxy.ts.
        source: "/((?!embed/[^/]+/?$).*)",
        headers: [{ key: "X-Frame-Options", value: "SAMEORIGIN" }],
      },
      {
        // Only public viewer assets are readable by the opaque preview iframe.
        source: "/file-preview/:path*",
        headers: [
          { key: "Access-Control-Allow-Origin", value: "*" },
          { key: "Cache-Control", value: "public, max-age=3600" },
        ],
      },
      {
        // HTML and RSC payloads reference build-specific chunks. Do not let a
        // deployment leave an old shell in a shared cache.
        source: "/((?!_next/static/|_next/image/|file-preview/).*)",
        headers: [{ key: "Cache-Control", value: "no-store" }],
      },
    ]
  },
}

export default nextConfig
