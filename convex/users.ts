import { ConvexError, v } from "convex/values";
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
} from "./_generated/server";
import { getViewer, requireAdmin } from "./lib/auth";
import { vRole } from "./lib/constants";

/**
 * Called by the client right after sign-in. Creates the user row on first
 * visit and keeps name/email in sync with Clerk. New users always get the
 * "user" role; nothing the client sends can change that.
 *
 * The email is stored only if the token's `email_verified` claim is true
 * (a custom session-token claim; see README, Local setup, step 2). An
 * unverified address could belong to someone else, so we never send
 * notifications to it.
 */
export const ensureViewer = mutation({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (identity === null) throw new ConvexError("Please sign in first.");

    const name =
      identity.name ?? identity.givenName ?? identity.nickname ?? "Neighbor";
    const email =
      identity.emailVerified === true && identity.email
        ? identity.email.toLowerCase()
        : undefined;

    const existing = await getViewer(ctx);
    if (existing !== null) {
      if (existing.name !== name || existing.email !== email) {
        await ctx.db.patch("users", existing._id, { name, email });
      }
      return existing._id;
    }
    return await ctx.db.insert("users", {
      tokenIdentifier: identity.tokenIdentifier,
      name,
      email,
      role: "user",
      trustedLender: false,
    });
  },
});

/** What the UI needs about the signed-in user. */
export const viewer = query({
  args: {},
  handler: async (ctx) => {
    const user = await getViewer(ctx);
    if (user === null) return null;
    return {
      _id: user._id,
      name: user.name,
      role: user.role,
      trustedLender: user.trustedLender,
    };
  },
});

/** Admin: list users so they can be marked as Trusted Lenders. */
export const listForAdmin = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const users = await ctx.db.query("users").order("desc").take(200);
    return users.map((user) => ({
      _id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
      trustedLender: user.trustedLender,
    }));
  },
});

/** Admin: grant or remove the "Trusted Lender" badge. */
export const setTrustedLender = mutation({
  args: { userId: v.id("users"), trusted: v.boolean() },
  handler: async (ctx, { userId, trusted }) => {
    await requireAdmin(ctx);
    const target = await ctx.db.get("users", userId);
    if (target === null) throw new ConvexError("User not found.");
    await ctx.db.patch("users", userId, { trustedLender: trusted });
  },
});

/**
 * Internal only (not callable from the browser): find a user's id by their
 * verified email, to use with setRole. Refuses unless exactly one matches.
 *   npx convex run users:findByEmail '{"email":"you@example.com"}'
 */
export const findByEmail = internalQuery({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    const matches = await ctx.db
      .query("users")
      .withIndex("by_email", (q) => q.eq("email", email.toLowerCase()))
      .take(2);
    if (matches.length !== 1) {
      throw new ConvexError(
        matches.length === 0
          ? "No user with that verified email. Sign in once first."
          : "More than one user has that email. Use their id instead.",
      );
    }
    const [user] = matches;
    return {
      userId: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
    };
  },
});

/**
 * Internal only: grant or remove the admin role, by user id.
 *   npx convex run users:setRole '{"userId":"<id>","role":"admin"}'
 */
export const setRole = internalMutation({
  args: { userId: v.id("users"), role: vRole },
  handler: async (ctx, { userId, role }) => {
    const user = await ctx.db.get("users", userId);
    if (user === null) throw new ConvexError("User not found.");
    await ctx.db.patch("users", userId, { role });
    return { userId, name: user.name, email: user.email, role };
  },
});
