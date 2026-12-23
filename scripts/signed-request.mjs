#!/usr/bin/env node
// Sends a signed request to a LendLoop Convex HTTP endpoint, the same way n8n
// does. Handy for checking the endpoints without n8n.
//
//   N8N_TO_CONVEX_SECRET=... CONVEX_SITE_URL=http://127.0.0.1:3211 \
//     node scripts/signed-request.mjs GET /n8n/overdue-loans
//   ... node scripts/signed-request.mjs POST /n8n/reminders \
//         '{"loanId":"...","idempotencyKey":"reminder:<loanId>:2026-01-31"}'
//
// Add --stale to send a 10-minute-old timestamp, or --bad-signature to
// tamper with the signature; both should get a 401.
import { createHmac } from "node:crypto";

const [method = "GET", path = "/n8n/overdue-loans", body = "", ...flags] =
  process.argv.slice(2);
const secret = process.env.N8N_TO_CONVEX_SECRET;
const baseUrl = process.env.CONVEX_SITE_URL ?? "http://127.0.0.1:3211";
if (!secret) {
  console.error("Set N8N_TO_CONVEX_SECRET first.");
  process.exit(1);
}

const offset = flags.includes("--stale") ? 600 : 0;
const timestamp = String(Math.floor(Date.now() / 1000) - offset);
// Same string Convex verifies: timestamp, method, path and raw body.
let signature = createHmac("sha256", secret)
  .update(`${timestamp}.${method.toUpperCase()}.${path}.${body}`)
  .digest("hex");
if (flags.includes("--bad-signature")) signature = signature.replace(/^./, "0");

const response = await fetch(new URL(path, baseUrl), {
  method,
  headers: {
    "Content-Type": "application/json",
    "X-LendLoop-Timestamp": timestamp,
    "X-LendLoop-Signature": signature,
  },
  body: method === "GET" ? undefined : body,
});
console.log(response.status, await response.text());
