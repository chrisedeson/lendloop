import { ConvexError, v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { addDays, toIsoDate } from "./lib/dates";

/**
 * Demo data for local testing, including an overdue loan so the reminder
 * workflow has something to do (the UI cannot create a loan in the past).
 * Internal only:
 *   npx convex run seed:demo
 *   npx convex run seed:demo '{"borrowerEmail":"you@example.com"}'
 * With borrowerEmail (an account that has signed in once), you become the
 * borrower of the overdue loan, so it shows under "My requests".
 */
export const demo = internalMutation({
  args: { borrowerEmail: v.optional(v.string()) },
  handler: async (ctx, { borrowerEmail }) => {
    const existing = await ctx.db
      .query("users")
      .withIndex("by_token", (q) => q.eq("tokenIdentifier", "seed|ada"))
      .unique();
    if (existing !== null) throw new ConvexError("Demo data already exists.");

    const ada = await ctx.db.insert("users", {
      tokenIdentifier: "seed|ada",
      name: "Ada (demo)",
      email: "ada@example.com",
      role: "user",
      trustedLender: true,
    });
    const ben = await ctx.db.insert("users", {
      tokenIdentifier: "seed|ben",
      name: "Ben (demo)",
      email: "ben@example.com",
      role: "user",
      trustedLender: false,
    });

    let borrower = ben;
    if (borrowerEmail) {
      const you = await ctx.db
        .query("users")
        .withIndex("by_email", (q) =>
          q.eq("email", borrowerEmail.toLowerCase()),
        )
        .unique();
      if (you === null)
        throw new ConvexError("Sign in once with that email first.");
      borrower = you._id;
    }

    const tool = (
      name: string,
      category: "power_tools" | "garden" | "camping" | "kitchen",
      description: string,
    ) =>
      ctx.db.insert("tools", {
        ownerId: ada,
        name,
        category,
        condition: "good",
        description,
        status: "active",
      });

    const drill = await tool(
      "Cordless drill",
      "power_tools",
      "18V, two batteries, bits included.",
    );
    const tent = await tool(
      "4-person tent",
      "camping",
      "Waterproof, packs small.",
    );
    await tool("Hedge trimmer", "garden", "Electric, 50 cm blade.");
    await tool("Stand mixer", "kitchen", "Comes with dough hook and whisk.");

    const today = toIsoDate(Date.now());
    const overdue = await ctx.db.insert("loans", {
      toolId: drill,
      ownerId: ada,
      borrowerId: borrower,
      startDate: addDays(today, -7),
      endDate: addDays(today, -2),
      status: "approved",
      decidedAt: Date.now(),
    });
    const pending = await ctx.db.insert("loans", {
      toolId: tent,
      ownerId: ada,
      borrowerId: borrower,
      startDate: addDays(today, 3),
      endDate: addDays(today, 5),
      status: "requested",
    });
    return { overdueLoanId: overdue, pendingLoanId: pending };
  },
});
