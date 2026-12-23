import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["convex/**/*.test.ts"],
    // Matches the Convex runtime more closely than Node does.
    environment: "edge-runtime",
    server: { deps: { inline: ["convex-test"] } },
    // Test-only values; real ones are set with `npx convex env set`.
    env: {
      CLERK_JWT_ISSUER_DOMAIN: "https://test.clerk.accounts.dev",
      CONVEX_TO_N8N_SECRET: "test-convex-to-n8n-secret",
      N8N_TO_CONVEX_SECRET: "test-n8n-to-convex-secret",
    },
  },
});
