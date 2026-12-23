import { v } from "convex/values";
import { internalMutation, internalQuery, query } from "./_generated/server";
import { requireAdmin } from "./lib/auth";
import { recordEventOnce } from "./lib/automation";
import { vAutomationKind } from "./lib/constants";
import { daysBetween } from "./lib/dates";

/** Shared writer for automation events (used by notifications.deliver). */
export const record = internalMutation({
  args: {
    kind: vAutomationKind,
    idempotencyKey: v.string(),
    loanId: v.optional(v.id("loans")),
    detail: v.optional(v.string()),
  },
  handler: async (ctx, args) => await recordEventOnce(ctx, args),
});

const reminderKey = (loanId: string, asOf: string) =>
  `reminder:${loanId}:${asOf}`;

/**
 * Approved loans whose end date is before `asOf`, minus any that already
 * got today's reminder (so re-running the workflow the same day does not
 * remind anyone twice). Returns only what the reminder workflow needs.
 */
export const overdueLoans = internalQuery({
  args: { asOf: v.string() },
  handler: async (ctx, { asOf }) => {
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_status_endDate", (q) =>
        q.eq("status", "approved").lt("endDate", asOf),
      )
      .take(100);

    const result = [];
    for (const loan of loans) {
      const alreadyReminded = await ctx.db
        .query("automationEvents")
        .withIndex("by_key", (q) =>
          q.eq("idempotencyKey", reminderKey(loan._id, asOf)),
        )
        .first();
      if (alreadyReminded !== null) continue;

      const [tool, borrower] = await Promise.all([
        ctx.db.get("tools", loan.toolId),
        ctx.db.get("users", loan.borrowerId),
      ]);
      if (tool === null || borrower === null) continue;
      result.push({
        loanId: loan._id,
        borrowerName: borrower.name,
        borrowerEmail: borrower.email,
        toolName: tool.name,
        endDate: loan.endDate,
        daysOverdue: daysBetween(loan.endDate, asOf),
      });
    }
    return result;
  },
});

/**
 * Write-back from the overdue-reminder workflow. Idempotent on the key n8n
 * sends (`reminder:<loanId>:<asOf>`): a retried request returns
 * `duplicate: true` and adds nothing.
 */
export const recordReminder = internalMutation({
  args: { loanId: v.string(), idempotencyKey: v.string() },
  handler: async (ctx, { loanId, idempotencyKey }) => {
    const id = ctx.db.normalizeId("loans", loanId);
    if (id === null || (await ctx.db.get("loans", id)) === null) {
      return { ok: false as const, error: "unknown_loan" };
    }
    if (!/^reminder:[^:]+:\d{4}-\d{2}-\d{2}$/.test(idempotencyKey)) {
      return { ok: false as const, error: "bad_idempotency_key" };
    }
    if (!idempotencyKey.startsWith(`reminder:${id}:`)) {
      return { ok: false as const, error: "key_does_not_match_loan" };
    }
    const { duplicate } = await recordEventOnce(ctx, {
      kind: "reminder_sent",
      idempotencyKey,
      loanId: id,
      detail: "Overdue reminder sent to the borrower",
    });
    return { ok: true as const, duplicate };
  },
});

/** Called by the n8n error workflow, so failed runs show up in /admin. */
export const recordWorkflowFailure = internalMutation({
  args: {
    executionId: v.string(),
    workflowName: v.string(),
    nodeName: v.optional(v.string()),
    message: v.string(),
  },
  handler: async (ctx, args) => {
    const where = args.nodeName
      ? `${args.workflowName} / ${args.nodeName}`
      : args.workflowName;
    return await recordEventOnce(ctx, {
      kind: "workflow_failed",
      idempotencyKey: `workflow_failed:${args.executionId}`,
      detail: `${where}: ${args.message}`,
    });
  },
});

/** Admin: recent automation failures from both directions. */
export const recentFailures = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const [notifyFailures, workflowFailures] = await Promise.all([
      ctx.db
        .query("automationEvents")
        .withIndex("by_kind", (q) => q.eq("kind", "notification_failed"))
        .order("desc")
        .take(20),
      ctx.db
        .query("automationEvents")
        .withIndex("by_kind", (q) => q.eq("kind", "workflow_failed"))
        .order("desc")
        .take(20),
    ]);
    return [...notifyFailures, ...workflowFailures]
      .sort((a, b) => b._creationTime - a._creationTime)
      .slice(0, 20)
      .map((event) => ({
        _id: event._id,
        kind: event.kind,
        detail: event.detail,
        loanId: event.loanId,
        at: event._creationTime,
      }));
  },
});
