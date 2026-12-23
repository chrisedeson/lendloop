import { defineApp } from "convex/server";
import { v } from "convex/values";

// Environment variables the backend expects. Declaring them here makes a
// deploy fail early if a required one is missing, and gives typed access via
// `import { env } from "./_generated/server"`. Values are set with
// `npx convex env set NAME value`, never in code.
const app = defineApp({
  env: {
    // Clerk Frontend API URL, used by auth.config.ts to validate JWTs.
    CLERK_JWT_ISSUER_DOMAIN: v.string(),
    // Convex signs outgoing webhook calls to n8n with this secret.
    CONVEX_TO_N8N_SECRET: v.string(),
    // n8n signs its calls to our HTTP endpoints with this secret.
    N8N_TO_CONVEX_SECRET: v.string(),
    // n8n Webhook URL for the request-notification workflow. Optional so the
    // app runs without n8n; a missing URL is recorded as a visible event.
    N8N_NOTIFY_WEBHOOK_URL: v.optional(v.string()),
  },
});

export default app;
