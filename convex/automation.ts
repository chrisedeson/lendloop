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

/** Most loans returned per call; a later run picks up the rest. */
export const OVERDUE_BATCH_SIZE = 100;

/**
 * Approved loans whose end date is before `asOf` and that have not had a
 * reminder for `asOf` yet. Returns only what the reminder workflow needs.
 *
 * We stream the index instead of taking a fixed number of rows first, so
 * loans already reminded today are skipped and can never crowd out ones
 * that still need a reminder.
 */
export const overdueLoans = internalQuery({
  args: { asOf: v.string() },
  handler: async (ctx, { asOf }) => {
    const loans = [];
    let hasMore = false;
    const overdue = ctx.db
      .query("loans")
      .withIndex("by_status_endDate", (q) =>
        q.eq("status", "approved").lt("endDate", asOf),
      );
    for await (const loan of overdue) {
      if (loan.lastRemindedOn === asOf) continue;
      if (loans.length === OVERDUE_BATCH_SIZE) {
        hasMore = true;
        break;
      }
      const [tool, borrower] = await Promise.all([
        ctx.db.get("tools", loan.toolId),
        ctx.db.get("users", loan.borrowerId),
      ]);
      // No verified email means nobody to remind; the lender still sees
      // the "Overdue" badge in the app.
      if (tool === null || borrower === null || !borrower.email) continue;
      loans.push({
        loanId: loan._id,
        borrowerName: borrower.name,
        borrowerEmail: borrower.email,
        toolName: tool.name,
        endDate: loan.endDate,
        daysOverdue: daysBetween(loan.endDate, asOf),
      });
    }
    return { loans, hasMore };
  },
});

const REMINDER_KEY = /^reminder:([^:]+):(\d{4}-\d{2}-\d{2})$/;

/**
 * Write-back from the overdue-reminder workflow. Idempotent on the key n8n
 * sends (`reminder:<loanId>:<asOf>`): a retried request returns
 * `duplicate: true` and adds nothing.
 */
export const recordReminder = internalMutation({
  args: { loanId: v.string(), idempotencyKey: v.string() },
  handler: async (ctx, { loanId, idempotencyKey }) => {
    const id = ctx.db.normalizeId("loans", loanId);
    const loan = id === null ? null : await ctx.db.get("loans", id);
    if (loan === null) return { ok: false as const, error: "unknown_loan" };

    const match = REMINDER_KEY.exec(idempotencyKey);
    if (match === null) {
      return { ok: false as const, error: "bad_idempotency_key" };
    }
    const [, keyLoanId, remindedOn] = match;
    if (keyLoanId !== loan._id) {
      return { ok: false as const, error: "key_does_not_match_loan" };
    }

    const { duplicate } = await recordEventOnce(ctx, {
      kind: "reminder_sent",
      idempotencyKey,
      loanId: loan._id,
      detail: "Overdue reminder sent to the borrower",
    });
    // Safe to repeat: only ever moves the date forward.
    if ((loan.lastRemindedOn ?? "") < remindedOn) {
      await ctx.db.patch("loans", loan._id, { lastRemindedOn: remindedOn });
    }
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
