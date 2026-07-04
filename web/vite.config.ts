// SPDX-License-Identifier: AGPL-3.0-or-later
/// <reference types="vitest/config" />
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// The backend runs on 127.0.0.1:3000 (localhost-only by default, SPEC §11.3). In dev we proxy the API
// and the chat WebSocket to it so the client is same-origin and needs no CORS handling.
const BACKEND = "http://127.0.0.1:3000";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/onboarding": BACKEND,
      "/workspace": BACKEND,
      "/secrets": BACKEND,
      "/pages": BACKEND,
      "/trash": BACKEND,
      "/chat": BACKEND,
      "/agent-label": BACKEND,
      "/confirmations": BACKEND,
      "/agent-stream": { target: BACKEND, ws: true },
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
