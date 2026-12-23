/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { api, internal } from "./_generated/api";
import schema from "./schema";

// All Convex modules, for convex-test (it locates them via `_generated`).
export const modules = import.meta.glob("./**/*.ts");

export function newBackend() {
  return convexTest(schema, modules);
}

type Backend = ReturnType<typeof newBackend>;

/** Signs a user in and creates their row, the way the app does on login. */
export async function signIn(t: Backend, name: string) {
  const email = `${name.toLowerCase()}@example.com`;
  const as = t.withIdentity({
    name,
    email,
    emailVerified: true,
    tokenIdentifier: `test|${name}`,
  });
  const userId = await as.mutation(api.users.ensureViewer, {});
  return { as, userId, email };
}

export async function signInAdmin(t: Backend, name: string) {
  const user = await signIn(t, name);
  await t.mutation(internal.users.setRole, {
    userId: user.userId,
    role: "admin",
  });
  return user;
}

export const drill = {
  name: "Cordless drill",
  category: "power_tools",
  condition: "good",
  description: "18V with two batteries",
} as const;

/** "YYYY-MM-DD", `offset` days from today (UTC). */
export function day(offset: number): string {
  return new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
}
