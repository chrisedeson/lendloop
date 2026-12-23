import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import {
  vAutomationKind,
  vCategory,
  vCondition,
  vLoanStatus,
  vRole,
} from "./lib/constants";

export default defineSchema({
  // One row per Clerk user, created on first sign-in by users.ensureViewer.
  // `role` is never taken from client input: see users.setRole (internal).
  users: defineTable({
    tokenIdentifier: v.string(),
    name: v.string(),
    // Only stored when Clerk says the address is verified.
    email: v.optional(v.string()),
    role: vRole,
    trustedLender: v.boolean(),
  })
    .index("by_token", ["tokenIdentifier"])
    .index("by_email", ["email"]),

  // Listings are soft-deleted (status "removed") so loan history keeps
  // pointing at a real document.
  tools: defineTable({
    ownerId: v.id("users"),
    name: v.string(),
    category: vCategory,
    condition: vCondition,
    description: v.string(),
    status: v.union(v.literal("active"), v.literal("removed")),
    removedBy: v.optional(v.id("users")),
  })
    .index("by_status", ["status"])
    .index("by_status_category", ["status", "category"])
    .index("by_owner_status", ["ownerId", "status"]),

  // A borrow request and, once approved, the loan itself.
  // Dates are calendar days as "YYYY-MM-DD" strings, which sort correctly.
  loans: defineTable({
    toolId: v.id("tools"),
    ownerId: v.id("users"),
    borrowerId: v.id("users"),
    startDate: v.string(),
    endDate: v.string(),
    status: vLoanStatus,
    decidedAt: v.optional(v.number()),
    returnedAt: v.optional(v.number()),
    // The day this loan next needs an overdue reminder. Set on approval to
    // the day after endDate, then moved to the next day after each reminder
    // (or skip). The reminder query reads only loans due by today from the
    // index, so loans already handled today are never scanned.
    nextReminderOn: v.optional(v.string()),
  })
    .index("by_tool_status", ["toolId", "status"])
    .index("by_borrower", ["borrowerId"])
    .index("by_owner", ["ownerId"])
    .index("by_status_nextReminderOn", ["status", "nextReminderOn"]),

  // What the automations did, shown on each loan card and on /admin.
  // `idempotencyKey` is unique in practice: writers look it up by index
  // and insert in the same mutation, so retries never add a second row.
  automationEvents: defineTable({
    kind: vAutomationKind,
    idempotencyKey: v.string(),
    loanId: v.optional(v.id("loans")),
    detail: v.optional(v.string()),
  })
    .index("by_key", ["idempotencyKey"])
    .index("by_loan", ["loanId"])
    .index("by_kind", ["kind"]),
});
