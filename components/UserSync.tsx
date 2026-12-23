"use client";

import { useConvexAuth, useMutation } from "convex/react";
import { useEffect } from "react";
import { api } from "@/convex/_generated/api";

/** Creates or refreshes the signed-in user's Convex row after sign-in. */
export default function UserSync() {
  const { isAuthenticated } = useConvexAuth();
  const ensureViewer = useMutation(api.users.ensureViewer);
  useEffect(() => {
    if (isAuthenticated) void ensureViewer();
  }, [isAuthenticated, ensureViewer]);
  return null;
}
