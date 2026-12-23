import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { type QueryCtx, mutation, query } from "./_generated/server";
import {
  assertBorrower,
  assertLender,
  requireAdmin,
  requireUser,
} from "./lib/auth";
import { recentEventsForLoan } from "./lib/automation";
import { LIMITS, type LoanStatus } from "./lib/constants";
import {
  addDays,
  daysBetween,
  isIsoDate,
  rangesOverlap,
  toIsoDate,
} from "./lib/dates";
import { queueNotification } from "./lib/notify";

// ---------- helpers ----------

function validateRange(startDate: string, endDate: string) {
  if (!isIsoDate(startDate) || !isIsoDate(endDate)) {
    throw new ConvexError("Dates must look like 2026-01-31.");
  }
  if (endDate < startDate) {
    throw new ConvexError("The end date must be on or after the start date.");
  }
  // One day of slack so a user west of UTC can still pick "today".
  const today = toIsoDate(Date.now());
  if (startDate < addDays(today, -1)) {
    throw new ConvexError("The start date is in the past.");
  }
  if (startDate > addDays(today, LIMITS.maxDaysAhead)) {
    throw new ConvexError(
      `You can book at most ${LIMITS.maxDaysAhead} days ahead.`,
    );
  }
  if (daysBetween(startDate, endDate) + 1 > LIMITS.maxLoanDays) {
    throw new ConvexError(
      `A loan can last at most ${LIMITS.maxLoanDays} days.`,
    );
  }
}

async function loansForTool(
  ctx: QueryCtx,
  toolId: Id<"tools">,
  status: LoanStatus,
) {
  return await ctx.db
    .query("loans")
    .withIndex("by_tool_status", (q) =>
      q.eq("toolId", toolId).eq("status", status),
    )
    .take(100);
}

/**
 * Loads a loan for a state change and checks, in one place, that the caller
 * is the right party and the loan is in the expected state.
 */
async function loadForTransition(
  ctx: QueryCtx,
  loanId: Id<"loans">,
  party: "lender" | "borrower",
  expected: LoanStatus,
) {
  const viewer = await requireUser(ctx);
  const loan = await ctx.db.get("loans", loanId);
  if (loan === null) throw new ConvexError("Request not found.");
  if (party === "lender") assertLender(viewer, loan);
  else assertBorrower(viewer, loan);
  if (loan.status !== expected) {
    throw new ConvexError(`This request is already ${loan.status}.`);
  }
  return loan;
}

async function toView(ctx: QueryCtx, loan: Doc<"loans">, viewer: Doc<"users">) {
  const [tool, owner, borrower, events] = await Promise.all([
    ctx.db.get("tools", loan.toolId),
    ctx.db.get("users", loan.ownerId),
    ctx.db.get("users", loan.borrowerId),
    recentEventsForLoan(ctx, loan._id, {
      includeDetail: viewer.role === "admin",
    }),
  ]);
  return {
    _id: loan._id,
    status: loan.status,
    startDate: loan.startDate,
    endDate: loan.endDate,
    requestedAt: loan._creationTime,
    toolName: tool?.name ?? "Removed tool",
    toolRemoved: tool?.status !== "active",
    ownerName: owner?.name ?? "Unknown",
    borrowerName: borrower?.name ?? "Unknown",
    events,
  };
}

// ---------- borrower actions ----------

export const request = mutation({
  args: { toolId: v.id("tools"), startDate: v.string(), endDate: v.string() },
  handler: async (ctx, { toolId, startDate, endDate }) => {
    const viewer = await requireUser(ctx);
    const tool = await ctx.db.get("tools", toolId);
    if (tool === null || tool.status !== "active") {
      throw new ConvexError("That listing no longer exists.");
    }
    if (tool.ownerId === viewer._id) {
      throw new ConvexError("You can't borrow your own tool.");
    }
    validateRange(startDate, endDate);
    const range = { startDate, endDate };

    const approved = await loansForTool(ctx, toolId, "approved");
    if (approved.some((loan) => rangesOverlap(loan, range))) {
      throw new ConvexError(
        "The tool is already booked for some of those days.",
      );
    }
    const pending = await loansForTool(ctx, toolId, "requested");
    if (
      pending.some(
        (loan) => loan.borrowerId === viewer._id && rangesOverlap(loan, range),
      )
    ) {
      throw new ConvexError("You already asked for these dates.");
    }

    const loanId = await ctx.db.insert("loans", {
      toolId,
      ownerId: tool.ownerId,
      borrowerId: viewer._id,
      startDate,
      endDate,
      status: "requested",
    });
    await queueNotification(ctx, { _id: loanId, status: "requested" }, "owner");
    return loanId;
  },
});

export const cancel = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    await loadForTransition(ctx, loanId, "borrower", "requested");
    await ctx.db.patch("loans", loanId, {
      status: "cancelled",
      decidedAt: Date.now(),
    });
    await queueNotification(ctx, { _id: loanId, status: "cancelled" }, "owner");
  },
});

// ---------- lender actions ----------

export const approve = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const loan = await loadForTransition(ctx, loanId, "lender", "requested");
    const tool = await ctx.db.get("tools", loan.toolId);
    if (tool === null || tool.status !== "active") {
      throw new ConvexError("That listing no longer exists.");
    }
    // Runs inside the mutation's transaction, so two approvals racing for
    // the same days cannot both succeed.
    const approved = await loansForTool(ctx, loan.toolId, "approved");
    if (approved.some((other) => rangesOverlap(other, loan))) {
      throw new ConvexError("Those dates overlap a loan you already approved.");
    }
    await ctx.db.patch("loans", loanId, {
      status: "approved",
      decidedAt: Date.now(),
      // First day it counts as overdue (see automation.dueReminders).
      nextReminderOn: addDays(loan.endDate, 1),
    });
    await queueNotification(
      ctx,
      { _id: loanId, status: "approved" },
      "borrower",
    );
  },
});

export const decline = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    await loadForTransition(ctx, loanId, "lender", "requested");
    await ctx.db.patch("loans", loanId, {
      status: "declined",
      decidedAt: Date.now(),
    });
    await queueNotification(
      ctx,
      { _id: loanId, status: "declined" },
      "borrower",
    );
  },
});

export const markReturned = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    await loadForTransition(ctx, loanId, "lender", "approved");
    await ctx.db.patch("loans", loanId, {
      status: "returned",
      returnedAt: Date.now(),
    });
    await queueNotification(
      ctx,
      { _id: loanId, status: "returned" },
      "borrower",
    );
  },
});

// ---------- views ----------

/** "My requests": things I asked to borrow. */
export const myRequests = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireUser(ctx);
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_borrower", (q) => q.eq("borrowerId", viewer._id))
      .order("desc")
      .take(50);
    return await Promise.all(loans.map((loan) => toView(ctx, loan, viewer)));
  },
});

/** "Incoming requests": requests and loans on my tools. */
export const incoming = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireUser(ctx);
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_owner", (q) => q.eq("ownerId", viewer._id))
      .order("desc")
      .take(50);
    return await Promise.all(loans.map((loan) => toView(ctx, loan, viewer)));
  },
});

/** Admin: every loan. */
export const listForAdmin = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireAdmin(ctx);
    const loans = await ctx.db.query("loans").order("desc").take(100);
    return await Promise.all(loans.map((loan) => toView(ctx, loan, viewer)));
  },
});
