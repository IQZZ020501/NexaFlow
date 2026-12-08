import { defineConfig, devices } from "@playwright/test"

const isCI = Boolean(process.env.CI)

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.e2e.ts",
  workers: 1,
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://127.0.0.1:3181",
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: "uv --directory ../backend run --locked python -m scripts.e2e_api",
      url: "http://127.0.0.1:8131/health",
      timeout: 60_000,
    },
    {
      // Compile dashboard routes before the browser starts on CI runners.
      command: isCI
        ? "bun run build && bun run start --hostname 127.0.0.1 --port 3181"
        : "bun run dev --hostname 127.0.0.1 --port 3181",
      url: "http://127.0.0.1:3181/login",
      env: { NEXAFLOW_API_PROXY: "http://127.0.0.1:8131" },
      timeout: isCI ? 180_000 : 60_000,
    },
  ],
})
