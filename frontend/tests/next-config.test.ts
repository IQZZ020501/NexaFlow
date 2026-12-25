import { expect, test } from "bun:test"
import { unstable_getResponseFromNextConfig } from "next/experimental/testing/server"

import nextConfig from "../next.config"

test.each([
  "/",
  "/app/apps",
  "/app/apps/example",
  "/app/apps/example/settings",
  "/workflow/example",
  "/chat/example",
  "/chat/example/projects/demo",
])("limits microphone access to the same origin at %s", async (path) => {
  const response = await unstable_getResponseFromNextConfig({
    url: `http://localhost:3000${path}`,
    nextConfig,
  })
  expect(response.headers.get("Permissions-Policy")).toBe(
    "camera=(), microphone=(self), geolocation=()"
  )
})
