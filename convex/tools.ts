import { ConvexError, v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { type QueryCtx, mutation, query } from "./_generated/server";
import {
  assertOwner,
  assertOwnerOrAdmin,
  requireAdmin,
  requireUser,
} from "./lib/auth";
import { LIMITS, vCategory, vCondition } from "./lib/constants";
import { isIsoDate } from "./lib/dates";
import { queueNotification } from "./lib/notify";

const toolFields = {
  name: v.string(),
  category: vCategory,
  condition: vCondition,
  description: v.string(),
};

function cleanText(input: { name: string; description: string }) {
  const name = input.name.trim();
  const description = input.description.trim();
  const { min, max } = LIMITS.toolName;
  if (name.length < min || name.length > max) {
    throw new ConvexError(`Name must be ${min} to ${max} characters.`);
  }
  if (description.length > LIMITS.description.max) {
    throw new ConvexError(
      `Description must be at most ${LIMITS.description.max} characters.`,
    );
  }
  return { name, description };
}

async function getActiveTool(ctx: QueryCtx, toolId: Id<"tools">) {
  const tool = await ctx.db.get("tools", toolId);
  if (tool === null || tool.status !== "active") {
    throw new ConvexError("That listing no longer exists.");
  }
  return tool;
}

async function approvedLoans(ctx: QueryCtx, toolId: Id<"tools">) {
  return await ctx.db
    .query("loans")
    .withIndex("by_tool_status", (q) =>
      q.eq("toolId", toolId).eq("status", "approved"),
    )
    .take(50);
}

/**
 * Public landing page. Returns name and category only: no owner, no ids,
 * no descriptions. Works without signing in.
 */
export const listPublic = query({
  args: {},
  handler: async (ctx) => {
    const tools = await ctx.db
      .query("tools")
      .withIndex("by_status", (q) => q.eq("status", "active"))
      .order("desc")
      .take(100);
    return tools.map((tool) => ({ name: tool.name, category: tool.category }));
  },
});

/**
 * Signed-in browse view with availability. `today` comes from the browser
 * (queries should not read the clock); it only affects the "available now"
 * label, never who can do what.
 */
export const list = query({
  args: { category: v.optional(vCategory), today: v.string() },
  handler: async (ctx, { category, today }) => {
    const viewer = await requireUser(ctx);
    if (!isIsoDate(today)) throw new ConvexError("Invalid date.");

    const tools = category
      ? await ctx.db
          .query("tools")
          .withIndex("by_status_category", (q) =>
            q.eq("status", "active").eq("category", category),
          )
          .order("desc")
          .take(100)
      : await ctx.db
          .query("tools")
          .withIndex("by_status", (q) => q.eq("status", "active"))
          .order("desc")
          .take(100);

    return await Promise.all(
      tools.map(async (tool) => {
        const [owner, approved] = await Promise.all([
          ctx.db.get("users", tool.ownerId),
          approvedLoans(ctx, tool._id),
        ]);
        // Approved and not yet returned: the tool is out if the loan started.
        const bookings = approved
          .map(({ startDate, endDate }) => ({ startDate, endDate }))
          .sort((a, b) => a.startDate.localeCompare(b.startDate));
        return {
          _id: tool._id,
          name: tool.name,
          category: tool.category,
          condition: tool.condition,
          description: tool.description,
          ownerName: owner?.name ?? "A neighbor",
          ownerTrusted: owner?.trustedLender ?? false,
          isMine: tool.ownerId === viewer._id,
          availableNow: !bookings.some((b) => b.startDate <= today),
          bookings,
        };
      }),
    );
  },
});

/** "My listings". */
export const mine = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireUser(ctx);
    const tools = await ctx.db
      .query("tools")
      .withIndex("by_owner_status", (q) =>
        q.eq("ownerId", viewer._id).eq("status", "active"),
      )
      .order("desc")
      .take(100);
    return await Promise.all(
      tools.map(async (tool) => {
        const pending = await ctx.db
          .query("loans")
          .withIndex("by_tool_status", (q) =>
            q.eq("toolId", tool._id).eq("status", "requested"),
          )
          .first();
        const approved = await approvedLoans(ctx, tool._id);
        return {
          _id: tool._id,
          name: tool.name,
          category: tool.category,
          condition: tool.condition,
          description: tool.description,
          hasPendingRequests: pending !== null,
          hasApprovedLoans: approved.length > 0,
        };
      }),
    );
  },
});

/** Admin: every active listing with its owner's name, for moderation. */
export const listForAdmin = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const tools = await ctx.db
      .query("tools")
      .withIndex("by_status", (q) => q.eq("status", "active"))
      .order("desc")
      .take(200);
    return await Promise.all(
      tools.map(async (tool) => {
        const owner = await ctx.db.get("users", tool.ownerId);
        return {
          _id: tool._id,
          name: tool.name,
          category: tool.category,
          ownerName: owner?.name ?? "Unknown",
        };
      }),
    );
  },
});

export const create = mutation({
  args: toolFields,
  handler: async (ctx, args) => {
    const viewer = await requireUser(ctx);
    const { name, description } = cleanText(args);
    return await ctx.db.insert("tools", {
      ownerId: viewer._id,
      name,
      category: args.category,
      condition: args.condition,
      description,
      status: "active",
    });
  },
});

export const update = mutation({
  args: { toolId: v.id("tools"), ...toolFields },
  handler: async (ctx, { toolId, ...args }) => {
    const viewer = await requireUser(ctx);
    const tool = await getActiveTool(ctx, toolId);
    assertOwner(viewer, tool);
    const { name, description } = cleanText(args);
    await ctx.db.patch("tools", toolId, {
      name,
      description,
      category: args.category,
      condition: args.condition,
    });
  },
});

/**
 * Owner deletes their listing, or an admin removes any listing. It is a
 * soft delete so past loans keep their history. Pending requests are
 * cancelled and each borrower is notified.
 */
export const remove = mutation({
  args: { toolId: v.id("tools") },
  handler: async (ctx, { toolId }) => {
    const viewer = await requireUser(ctx);
    const tool = await getActiveTool(ctx, toolId);
    assertOwnerOrAdmin(viewer, tool);

    const lentOut = (await approvedLoans(ctx, toolId)).length > 0;
    if (lentOut && viewer.role !== "admin") {
      throw new ConvexError(
        "This tool is lent out or booked. Mark the loan returned first.",
      );
    }

    await ctx.db.patch("tools", toolId, {
      status: "removed",
      removedBy: viewer._id,
    });

    const pending = await ctx.db
      .query("loans")
      .withIndex("by_tool_status", (q) =>
        q.eq("toolId", toolId).eq("status", "requested"),
      )
      .take(100);
    for (const loan of pending) {
      await ctx.db.patch("loans", loan._id, {
        status: "cancelled",
        decidedAt: Date.now(),
      });
      await queueNotification(
        ctx,
        { _id: loan._id, status: "cancelled" },
        "borrower",
      );
    }
  },
});
