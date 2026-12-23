import { httpRouter } from "convex/server";
import { internal } from "./_generated/api";
import { env, httpAction } from "./_generated/server";
import { toIsoDate } from "./lib/dates";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, verifyRequest } from "./lib/hmac";

// Endpoints called by n8n. Every request must carry a valid HMAC signature
// made with N8N_TO_CONVEX_SECRET and a fresh timestamp; anything else gets
// a 401 before we parse the body or touch the database.

const MAX_BODY_BYTES = 10_000;

function json(status: number, data: unknown): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function readVerifiedBody(request: Request): Promise<string | Response> {
  const rawBody = await request.text();
  if (rawBody.length > MAX_BODY_BYTES) {
    return json(413, { error: "body_too_large" });
  }
  const path = new URL(request.url).pathname;
  const result = await verifyRequest({
    secret: env.N8N_TO_CONVEX_SECRET,
    method: request.method,
    path,
    rawBody,
    timestamp: request.headers.get(TIMESTAMP_HEADER),
    signature: request.headers.get(SIGNATURE_HEADER),
  });
  if (!result.ok) {
    // The reason goes to the Convex logs only, not to the caller.
    console.warn(`Rejected ${request.method} ${path}: ${result.reason}`);
    return json(401, { error: "unauthorized" });
  }
  return rawBody;
}

function parseObject(rawBody: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(rawBody);
    return typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

const isString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 300;

const http = httpRouter();

// Overdue-reminder workflow, step 1: which loans need a reminder today?
// Its only write moves loans whose borrower can't be emailed to tomorrow,
// which is safe to repeat (see automation.dueReminders).
http.route({
  path: "/n8n/overdue-loans",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const body = await readVerifiedBody(request);
    if (body instanceof Response) return body;
    // fetch() can't send a GET body, but a raw HTTP client can. Nothing
    // here reads one, so refuse rather than ignore it.
    if (body !== "") return json(400, { error: "GET takes no body" });

    const asOf = toIsoDate(Date.now());
    const { loans, hasMore } = await ctx.runMutation(
      internal.automation.dueReminders,
      { asOf },
    );
    return json(200, { asOf, loans, hasMore });
  }),
});

// Overdue-reminder workflow, step 2: record that a reminder went out.
http.route({
  path: "/n8n/reminders",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const rawBody = await readVerifiedBody(request);
    if (rawBody instanceof Response) return rawBody;

    const body = parseObject(rawBody);
    if (
      body === null ||
      !isString(body.loanId) ||
      !isString(body.idempotencyKey)
    ) {
      return json(400, { error: "expected loanId and idempotencyKey" });
    }
    const result = await ctx.runMutation(internal.automation.recordReminder, {
      loanId: body.loanId,
      idempotencyKey: body.idempotencyKey,
    });
    if (!result.ok) return json(400, { error: result.error });
    return json(200, { ok: true, duplicate: result.duplicate });
  }),
});

// Error workflow: make failed n8n runs visible in the app.
http.route({
  path: "/n8n/workflow-failures",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const rawBody = await readVerifiedBody(request);
    if (rawBody instanceof Response) return rawBody;

    const body = parseObject(rawBody);
    if (
      body === null ||
      !isString(body.failureKey) ||
      !isString(body.workflowName) ||
      typeof body.message !== "string"
    ) {
      return json(400, {
        error: "expected failureKey, workflowName, message",
      });
    }
    const result = await ctx.runMutation(
      internal.automation.recordWorkflowFailure,
      {
        failureKey: body.failureKey,
        workflowName: body.workflowName,
        nodeName: isString(body.nodeName) ? body.nodeName : undefined,
        executionId: isString(body.executionId) ? body.executionId : undefined,
        message: body.message.slice(0, 300),
      },
    );
    return json(200, { ok: true, duplicate: result.duplicate });
  }),
});

export default http;
