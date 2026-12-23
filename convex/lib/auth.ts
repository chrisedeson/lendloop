import { ConvexError } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

// Every public function decides who the caller is from ctx.auth (the Clerk
// JWT that Convex has already verified). No function takes a user id or a
// role as an argument.

export async function getViewer(ctx: QueryCtx): Promise<Doc<"users"> | null> {
  const identity = await ctx.auth.getUserIdentity();
  if (identity === null) return null;
  return await ctx.db
    .query("users")
    .withIndex("by_token", (q) =>
      q.eq("tokenIdentifier", identity.tokenIdentifier),
    )
    .unique();
}

export async function requireUser(ctx: QueryCtx): Promise<Doc<"users">> {
  const user = await getViewer(ctx);
  if (user === null) throw new ConvexError("Please sign in first.");
  return user;
}

export async function requireAdmin(ctx: QueryCtx): Promise<Doc<"users">> {
  const user = await requireUser(ctx);
  if (user.role !== "admin") throw new ConvexError("Admins only.");
  return user;
}

export function isOwner(user: Doc<"users">, tool: Doc<"tools">): boolean {
  return tool.ownerId === user._id;
}

/** Edit rights: only the owner. Admins can remove, not rewrite, listings. */
export function assertOwner(user: Doc<"users">, tool: Doc<"tools">): void {
  if (!isOwner(user, tool)) {
    throw new ConvexError("You can only change your own listings.");
  }
}

/** Remove rights: the owner, or any admin (moderation). */
export function assertOwnerOrAdmin(
  user: Doc<"users">,
  tool: Doc<"tools">,
): void {
  if (!isOwner(user, tool) && user.role !== "admin") {
    throw new ConvexError("You can only remove your own listings.");
  }
}

/** Lender-side actions (approve, decline, mark returned). */
export function assertLender(user: Doc<"users">, loan: Doc<"loans">): void {
  if (loan.ownerId !== user._id) {
    throw new ConvexError("Only the tool's owner can do that.");
  }
}

/** Borrower-side actions (cancel a pending request). */
export function assertBorrower(user: Doc<"users">, loan: Doc<"loans">): void {
  if (loan.borrowerId !== user._id) {
    throw new ConvexError("Only the person who asked can do that.");
  }
}
