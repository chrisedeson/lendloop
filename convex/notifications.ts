import { v } from "convex/values";
import { internal } from "./_generated/api";
import { env, internalAction, internalQuery } from "./_generated/server";
import { type LoanStatus, vLoanStatus } from "./lib/constants";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, signRequest } from "./lib/hmac";

const vRecipient = v.union(v.literal("owner"), v.literal("borrower"));

const EVENT_BY_STATUS: Record<LoanStatus, string> = {
  requested: "request_created",
  approved: "request_approved",
  declined: "request_declined",
  cancelled: "request_cancelled",
  returned: "loan_returned",
};

// Attempt 1 runs at once; on failure we retry after these delays, then give
// up and record a visible "notification_failed" event on the loan.
export const RETRY_DELAYS_MS = [30_000, 2 * 60_000, 10 * 60_000];
export const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;

/**
 * Builds the webhook body. Data minimisation: only what n8n needs to write
 * one message to one person. No user ids, roles, tool descriptions, or the
 * other party's email address.
 */
export const buildPayload = internalQuery({
  args: { loanId: v.id("loans"), status: vLoanStatus, notify: vRecipient },
  handler: async (ctx, { loanId, status, notify }) => {
    const loan = await ctx.db.get("loans", loanId);
    if (loan === null) return null;
    const [tool, owner, borrower] = await Promise.all([
      ctx.db.get("tools", loan.toolId),
      ctx.db.get("users", loan.ownerId),
      ctx.db.get("users", loan.borrowerId),
    ]);
    if (tool === null || owner === null || borrower === null) return null;

    const recipient = notify === "owner" ? owner : borrower;
    const otherParty = notify === "owner" ? borrower : owner;
    return {
      eventId: `${loanId}:${status}`,
      event: EVENT_BY_STATUS[status],
      recipient: { name: recipient.name, email: recipient.email },
      otherPartyName: otherParty.name,
      toolName: tool.name,
      startDate: loan.startDate,
      endDate: loan.endDate,
    };
  },
});

/**
 * Turns whatever went wrong into one of a few fixed strings. Raw error
 * messages can carry internal hostnames or response text, so they are
 * neither logged nor stored.
 */
export function describeFailure(error: unknown): string {
  // AbortSignal.timeout throws a DOMException, which is not always an
  // `instanceof Error`, so check the name only.
  const name = (error as { name?: unknown } | null)?.name;
  return name === "TimeoutError" || name === "AbortError"
    ? "n8n timed out"
    : "n8n unreachable";
}

export const deliver = internalAction({
  args: {
    loanId: v.id("loans"),
    status: vLoanStatus,
    notify: vRecipient,
    attempt: v.number(),
  },
  handler: async (ctx, args) => {
    const idempotencyKey = `notify:${args.loanId}:${args.status}`;
    const url = env.N8N_NOTIFY_WEBHOOK_URL;
    if (!url) {
      await ctx.runMutation(internal.automation.record, {
        kind: "notification_skipped",
        idempotencyKey,
        loanId: args.loanId,
        detail: "N8N_NOTIFY_WEBHOOK_URL is not set",
      });
      return;
    }

    const payload = await ctx.runQuery(internal.notifications.buildPayload, {
      loanId: args.loanId,
      status: args.status,
      notify: args.notify,
    });
    if (payload === null) return;
    if (!payload.recipient.email) {
      await ctx.runMutation(internal.automation.record, {
        kind: "notification_skipped",
        idempotencyKey,
        loanId: args.loanId,
        detail: `The ${args.notify} has no verified email address`,
      });
      return;
    }

    // Signed fresh on every attempt, so a retry never carries a stale
    // timestamp. Method and path are signed too (see lib/hmac.ts).
    const body = JSON.stringify(payload);
    const { timestamp, signature } = await signRequest(
      env.CONVEX_TO_N8N_SECRET,
      { method: "POST", path: new URL(url).pathname, rawBody: body },
    );

    let problem: string;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [TIMESTAMP_HEADER]: timestamp,
          [SIGNATURE_HEADER]: signature,
        },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok) {
        await ctx.runMutation(internal.automation.record, {
          kind: "notification_sent",
          idempotencyKey,
          loanId: args.loanId,
          detail: `Notified the ${args.notify} (${payload.event})`,
        });
        return;
      }
      problem = `n8n returned HTTP ${response.status}`;
    } catch (error) {
      problem = describeFailure(error);
    }

    if (args.attempt < MAX_ATTEMPTS) {
      console.warn(
        `Notification ${idempotencyKey} attempt ${args.attempt} failed: ${problem}. Retrying.`,
      );
      await ctx.scheduler.runAfter(
        RETRY_DELAYS_MS[args.attempt - 1],
        internal.notifications.deliver,
        { ...args, attempt: args.attempt + 1 },
      );
      return;
    }

    console.error(`Notification ${idempotencyKey} failed for good: ${problem}`);
    await ctx.runMutation(internal.automation.record, {
      kind: "notification_failed",
      idempotencyKey: `${idempotencyKey}:failed`,
      loanId: args.loanId,
      detail: `${problem} (gave up after ${MAX_ATTEMPTS} attempts)`,
    });
  },
});
