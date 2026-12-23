"use client";

import { useMutation, useQuery } from "convex/react";
import type { ReactNode } from "react";
import LoanCard from "@/components/LoanCard";
import SignedInOnly from "@/components/SignedInOnly";
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorText,
  Loading,
  PageTitle,
} from "@/components/ui";
import { api } from "@/convex/_generated/api";
import { categoryLabel, timeAgo } from "@/lib/format";
import { useSubmit } from "@/lib/useSubmit";

// Hidden from non-admins in the UI; every query and mutation used here
// calls requireAdmin() in Convex, which is what actually protects it.
export default function AdminPage() {
  return (
    <SignedInOnly adminOnly>
      <PageTitle
        title="Admin"
        subtitle="Moderate listings, review loans, manage Trusted Lenders."
      />
      <div className="space-y-10">
        <Section title="Automation failures">
          <Failures />
        </Section>
        <Section title="Members">
          <Members />
        </Section>
        <Section title="Listings">
          <Listings />
        </Section>
        <Section title="All loans">
          <AllLoans />
        </Section>
      </div>
    </SignedInOnly>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="mb-3 text-lg font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Failures() {
  const failures = useQuery(api.automation.recentFailures);
  if (failures === undefined) return <Loading />;
  if (failures.length === 0) return <Empty>No failed automation runs.</Empty>;
  return (
    <Card>
      <ul className="space-y-2 text-sm">
        {failures.map((failure) => (
          <li key={failure._id} className="text-red-700">
            {failure.kind === "workflow_failed"
              ? "n8n workflow failed"
              : "Notification failed"}{" "}
            {timeAgo(failure.at)}
            {failure.detail && (
              <span className="text-stone-500"> · {failure.detail}</span>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Members() {
  const users = useQuery(api.users.listForAdmin);
  const setTrusted = useMutation(api.users.setTrustedLender);
  const { pending, error, run } = useSubmit();
  if (users === undefined) return <Loading />;
  return (
    <Card>
      <ul className="divide-y divide-stone-100">
        {users.map((user) => (
          <li
            key={user._id}
            className="flex flex-wrap items-center justify-between gap-2 py-2"
          >
            <span className="text-sm">
              {user.name}{" "}
              <span className="text-stone-500">
                {user.email ?? "no verified email"}
              </span>{" "}
              {user.role === "admin" && <Badge tone="blue">Admin</Badge>}{" "}
              {user.trustedLender && <Badge tone="green">Trusted Lender</Badge>}
            </span>
            <Button
              variant="secondary"
              disabled={pending}
              onClick={() =>
                void run(() =>
                  setTrusted({
                    userId: user._id,
                    trusted: !user.trustedLender,
                  }),
                )
              }
            >
              {user.trustedLender
                ? "Remove Trusted Lender"
                : "Mark Trusted Lender"}
            </Button>
          </li>
        ))}
      </ul>
      <ErrorText message={error} />
    </Card>
  );
}

function Listings() {
  const tools = useQuery(api.tools.listForAdmin);
  const removeTool = useMutation(api.tools.remove);
  const { pending, error, run } = useSubmit();
  if (tools === undefined) return <Loading />;
  if (tools.length === 0) return <Empty>No active listings.</Empty>;
  return (
    <Card>
      <ul className="divide-y divide-stone-100">
        {tools.map((tool) => (
          <li
            key={tool._id}
            className="flex flex-wrap items-center justify-between gap-2 py-2"
          >
            <span className="text-sm">
              {tool.name} <Badge>{categoryLabel(tool.category)}</Badge>{" "}
              <span className="text-stone-500">by {tool.ownerName}</span>
            </span>
            <Button
              variant="danger"
              disabled={pending}
              onClick={() => {
                if (confirm(`Remove "${tool.name}" by ${tool.ownerName}?`)) {
                  void run(() => removeTool({ toolId: tool._id }));
                }
              }}
            >
              Remove
            </Button>
          </li>
        ))}
      </ul>
      <ErrorText message={error} />
    </Card>
  );
}

function AllLoans() {
  const loans = useQuery(api.loans.listForAdmin);
  if (loans === undefined) return <Loading />;
  if (loans.length === 0) return <Empty>No loans yet.</Empty>;
  return (
    <div className="space-y-3">
      {loans.map((loan) => (
        <LoanCard key={loan._id} loan={loan} perspective="admin" />
      ))}
    </div>
  );
}
