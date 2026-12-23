"use client";

import type { FunctionReturnType } from "convex/server";
import type { ReactNode } from "react";
import { api } from "@/convex/_generated/api";
import type { AutomationKind, LoanStatus } from "@/convex/lib/constants";
import { formatRange, localToday, timeAgo } from "@/lib/format";
import { Badge, type BadgeTone, Card } from "./ui";

export type LoanView = FunctionReturnType<typeof api.loans.myRequests>[number];

const STATUS: Record<LoanStatus, { label: string; tone: BadgeTone }> = {
  requested: { label: "Waiting for owner", tone: "amber" },
  approved: { label: "Approved", tone: "green" },
  declined: { label: "Declined", tone: "neutral" },
  cancelled: { label: "Cancelled", tone: "neutral" },
  returned: { label: "Returned", tone: "blue" },
};

/**
 * One borrow request or loan. `perspective` decides whose name to show;
 * `actions` holds the buttons the caller is allowed to use.
 */
export default function LoanCard({
  loan,
  perspective,
  actions,
}: {
  loan: LoanView;
  perspective: "borrower" | "lender" | "admin";
  actions?: ReactNode;
}) {
  const overdue = loan.status === "approved" && loan.endDate < localToday();
  const who = {
    borrower: `From ${loan.ownerName}`,
    lender: `Requested by ${loan.borrowerName}`,
    admin: `${loan.borrowerName} borrowing from ${loan.ownerName}`,
  }[perspective];

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-medium">
            {loan.toolName}
            {loan.toolRemoved && (
              <span className="ml-2 text-xs text-stone-500">
                (listing removed)
              </span>
            )}
          </h3>
          <p className="text-sm text-stone-600">
            {who} · {formatRange(loan.startDate, loan.endDate)}
          </p>
        </div>
        <div className="flex gap-1">
          {overdue && <Badge tone="red">Overdue</Badge>}
          <Badge tone={STATUS[loan.status].tone}>
            {STATUS[loan.status].label}
          </Badge>
        </div>
      </div>
      {actions && <div className="mt-3 flex flex-wrap gap-2">{actions}</div>}
      <Activity events={loan.events} />
    </Card>
  );
}

const EVENT_LABEL: Record<AutomationKind, string> = {
  notification_sent: "Notification sent",
  notification_failed: "Notification failed",
  notification_skipped: "Notification not sent",
  reminder_sent: "Reminder sent",
  reminder_skipped: "Reminder not sent",
  workflow_failed: "Workflow failed",
};

const isProblem = (kind: AutomationKind) =>
  kind === "notification_failed" ||
  kind === "notification_skipped" ||
  kind === "reminder_skipped" ||
  kind === "workflow_failed";

/** Recent automation activity, e.g. "Reminder sent 2 days ago". */
function Activity({ events }: { events: LoanView["events"] }) {
  if (events.length === 0) return null;
  return (
    <ul className="mt-3 space-y-1 border-t border-stone-100 pt-3 text-xs">
      {events.map((event) => (
        <li
          key={event._id}
          className={isProblem(event.kind) ? "text-red-700" : "text-stone-500"}
        >
          {EVENT_LABEL[event.kind]} {timeAgo(event.at)}
          {event.detail && (
            <span className="text-stone-400"> · {event.detail}</span>
          )}
        </li>
      ))}
    </ul>
  );
}
