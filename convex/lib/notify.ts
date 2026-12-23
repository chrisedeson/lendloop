import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

export type Recipient = "owner" | "borrower";

/**
 * Queues the n8n request-notification webhook for a loan status change.
 * The scheduler only runs it if the calling mutation commits, so a failed
 * mutation never sends a notification about a change that didn't happen.
 */
export async function queueNotification(
  ctx: MutationCtx,
  loan: Pick<Doc<"loans">, "_id" | "status">,
  notify: Recipient,
): Promise<void> {
  await ctx.scheduler.runAfter(0, internal.notifications.deliver, {
    loanId: loan._id,
    status: loan.status,
    notify,
    attempt: 1,
  });
}
