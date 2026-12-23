"use client";

import { SignInButton } from "@clerk/nextjs";
import {
  AuthLoading,
  Authenticated,
  Unauthenticated,
  useQuery,
} from "convex/react";
import type { ReactNode } from "react";
import { api } from "@/convex/_generated/api";
import { Button, Card, Loading } from "./ui";

/**
 * Renders children once the user is signed in and their Convex row exists.
 * This only shapes the UI; every Convex function checks access itself.
 */
export default function SignedInOnly({
  children,
  adminOnly = false,
}: {
  children: ReactNode;
  adminOnly?: boolean;
}) {
  return (
    <>
      <AuthLoading>
        <Loading />
      </AuthLoading>
      <Unauthenticated>
        <Card className="text-center">
          <p className="mb-4 text-stone-700">Sign in to lend or borrow.</p>
          <SignInButton mode="modal">
            <Button>Sign in</Button>
          </SignInButton>
        </Card>
      </Unauthenticated>
      <Authenticated>
        <WhenUserReady adminOnly={adminOnly}>{children}</WhenUserReady>
      </Authenticated>
    </>
  );
}

function WhenUserReady({
  children,
  adminOnly,
}: {
  children: ReactNode;
  adminOnly: boolean;
}) {
  const viewer = useQuery(api.users.viewer);
  // undefined while loading; null until UserSync has created the row.
  if (!viewer) return <Loading />;
  if (adminOnly && viewer.role !== "admin") {
    return <Card>This page is for admins only.</Card>;
  }
  return <>{children}</>;
}
