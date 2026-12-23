import { ConvexError } from "convex/values";

/** Messages we throw on purpose (ConvexError) are safe to show as-is. */
export function errorMessage(error: unknown): string {
  if (error instanceof ConvexError && typeof error.data === "string") {
    return error.data;
  }
  return "Something went wrong. Please try again.";
}
