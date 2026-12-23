import { v } from "convex/values";
import { internalMutation, query } from "./_generated/server";
import { requireAdmin } from "./lib/auth";
import { recordEventOnce } from "./lib/automation";
import { vAutomationKind } from "./lib/constants";
import { addDays, daysBetween } from "./lib/dates";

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

/** Most loans handled per call. n8n calls again while `hasMore` is true. */
export const OVERDUE_BATCH_SIZE = 50;

/**
 * Overdue loans that need a reminder today, for the reminder workflow.
 *
 * Reads at most one batch from the `by_status_nextReminderOn` index, which
 * only holds approved loans due by `asOf`. Loans already reminded (or
 * skipped) today have `nextReminderOn` in the future, so they are not read
 * at all. Each call does a bounded amount of work however many loans exist.
 *
 * A mutation, not a query, because it also handles loans whose borrower
 * cannot be emailed: it logs a skip and moves them to tomorrow, so they do
 * not come back in the next call.
 */
export const dueReminders = internalMutation({
  args: { asOf: v.string() },
  handler: async (ctx, { asOf }) => {
    const due = await ctx.db
      .query("loans")
      .withIndex("by_status_nextReminderOn", (q) =>
        // gt("") leaves out approved loans with no reminder date at all.
        q
          .eq("status", "approved")
          .gt("nextReminderOn", "")
          .lte("nextReminderOn", asOf),
      )
      .take(OVERDUE_BATCH_SIZE + 1);

    const loans = [];
    for (const loan of due.slice(0, OVERDUE_BATCH_SIZE)) {
      const [tool, borrower] = await Promise.all([
        ctx.db.get("tools", loan.toolId),
        ctx.db.get("users", loan.borrowerId),
      ]);
      if (tool === null || borrower === null || !borrower.email) {
        // Nobody to email. The lender still sees the Overdue badge.
        await recordEventOnce(ctx, {
          kind: "reminder_skipped",
          idempotencyKey: `reminder_skipped:${loan._id}:${asOf}`,
          loanId: loan._id,
          detail: "The borrower has no verified email address",
        });
        await ctx.db.patch("loans", loan._id, {
          nextReminderOn: addDays(asOf, 1),
        });
        continue;
      }
      loans.push({
        loanId: loan._id,
        borrowerName: borrower.name,
        borrowerEmail: borrower.email,
        toolName: tool.name,
        endDate: loan.endDate,
        daysOverdue: daysBetween(loan.endDate, asOf),
      });
    }
    return { loans, hasMore: due.length > OVERDUE_BATCH_SIZE };
  },
});

const REMINDER_KEY = /^reminder:([^:]+):(\d{4}-\d{2}-\d{2})$/;

/**
 * Write-back from the overdue-reminder workflow. Idempotent on the key n8n
 * sends (`reminder:<loanId>:<asOf>`): a retried request returns
 * `duplicate: true` and adds nothing. Moves the loan's next reminder to the
 * following day, which takes it out of today's batch.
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
    const next = addDays(remindedOn, 1);
    if ((loan.nextReminderOn ?? "") < next) {
      await ctx.db.patch("loans", loan._id, { nextReminderOn: next });
    }
    return { ok: true as const, duplicate };
  },
});

/**
 * Called by the n8n error workflow, so failed runs show up in /admin.
 * n8n sends `failureKey` = workflow + node + hour, so a node that keeps
 * failing adds one record per hour, not one per run.
 */
export const recordWorkflowFailure = internalMutation({
  args: {
    failureKey: v.string(),
    workflowName: v.string(),
    nodeName: v.optional(v.string()),
    executionId: v.optional(v.string()),
    message: v.string(),
  },
  handler: async (ctx, args) => {
    const where = args.nodeName
      ? `${args.workflowName} / ${args.nodeName}`
      : args.workflowName;
    const execution = args.executionId
      ? ` (n8n execution ${args.executionId})`
      : "";
    return await recordEventOnce(ctx, {
      kind: "workflow_failed",
      idempotencyKey: `workflow_failed:${args.failureKey}`,
      detail: `${where}: ${args.message}${execution}`,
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
