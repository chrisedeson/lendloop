import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { AutomationKind } from "./constants";

/**
 * Inserts an automation event unless one with the same idempotency key
 * already exists. Convex mutations are transactions, so two concurrent
 * retries cannot both pass the lookup and insert.
 */
export async function recordEventOnce(
  ctx: MutationCtx,
  event: {
    kind: AutomationKind;
    idempotencyKey: string;
    loanId?: Id<"loans">;
    detail?: string;
  },
): Promise<{ duplicate: boolean }> {
  const existing = await ctx.db
    .query("automationEvents")
    .withIndex("by_key", (q) => q.eq("idempotencyKey", event.idempotencyKey))
    .first();
  if (existing !== null) return { duplicate: true };
  await ctx.db.insert("automationEvents", {
    ...event,
    detail: event.detail?.slice(0, 300),
  });
  return { duplicate: false };
}

/**
 * The latest few events for a loan, newest first, for the loan cards.
 * Only admins get the `detail` text; borrowers and lenders see what
 * happened and when ("Notification failed 2 hours ago"), not why.
 */
export async function recentEventsForLoan(
  ctx: QueryCtx,
  loanId: Id<"loans">,
  { includeDetail }: { includeDetail: boolean },
  limit = 5,
) {
  const events = await ctx.db
    .query("automationEvents")
    .withIndex("by_loan", (q) => q.eq("loanId", loanId))
    .order("desc")
    .take(limit);
  return events.map((event) => ({
    _id: event._id,
    kind: event.kind,
    detail: includeDetail ? event.detail : undefined,
    at: event._creationTime,
  }));
}
