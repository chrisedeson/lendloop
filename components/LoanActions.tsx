"use client";

import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useSubmit } from "@/lib/useSubmit";
import { Button, ErrorText } from "./ui";

type Action = "approve" | "decline" | "cancel" | "markReturned";

const LABELS: Record<Action, string> = {
  approve: "Approve",
  decline: "Decline",
  cancel: "Cancel request",
  markReturned: "Mark returned",
};

/** Buttons for the loan actions this user may take; Convex re-checks each. */
export default function LoanActions({
  loanId,
  actions,
}: {
  loanId: Id<"loans">;
  actions: Action[];
}) {
  const mutations = {
    approve: useMutation(api.loans.approve),
    decline: useMutation(api.loans.decline),
    cancel: useMutation(api.loans.cancel),
    markReturned: useMutation(api.loans.markReturned),
  };
  const { pending, error, run } = useSubmit();

  return (
    <>
      {actions.map((action) => (
        <Button
          key={action}
          variant={
            action === "approve" || action === "markReturned"
              ? "primary"
              : "secondary"
          }
          disabled={pending}
          onClick={() => void run(() => mutations[action]({ loanId }))}
        >
          {LABELS[action]}
        </Button>
      ))}
      <ErrorText message={error} />
    </>
  );
}
