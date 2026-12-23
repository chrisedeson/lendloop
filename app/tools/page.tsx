"use client";

import type { FunctionReturnType } from "convex/server";
import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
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
import { CATEGORIES, CONDITIONS, type Category } from "@/convex/lib/constants";
import { categoryLabel, formatRange, localToday } from "@/lib/format";
import { useSubmit } from "@/lib/useSubmit";

type Tool = FunctionReturnType<typeof api.tools.list>[number];

export default function ToolsPage() {
  return (
    <SignedInOnly>
      <PageTitle
        title="Browse tools"
        subtitle="Pick dates and send a request. The owner approves or declines."
      />
      <ToolBrowser />
    </SignedInOnly>
  );
}

function ToolBrowser() {
  const [category, setCategory] = useState<Category | undefined>(undefined);
  const today = localToday();
  const tools = useQuery(api.tools.list, { category, today });

  return (
    <>
      <div className="mb-5 flex flex-wrap gap-2">
        <FilterChip
          active={category === undefined}
          onClick={() => setCategory(undefined)}
        >
          All
        </FilterChip>
        {(Object.keys(CATEGORIES) as Category[]).map((key) => (
          <FilterChip
            key={key}
            active={category === key}
            onClick={() => setCategory(key)}
          >
            {CATEGORIES[key]}
          </FilterChip>
        ))}
      </div>
      {tools === undefined ? (
        <Loading />
      ) : tools.length === 0 ? (
        <Empty>No tools in this category yet.</Empty>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {tools.map((tool) => (
            <ToolCard key={tool._id} tool={tool} today={today} />
          ))}
        </div>
      )}
    </>
  );
}

function FilterChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`rounded-full border px-3 py-1 text-sm ${
        active
          ? "border-brand-700 bg-brand-700 text-white"
          : "border-stone-300 bg-white text-stone-700 hover:bg-stone-100"
      }`}
    >
      {children}
    </button>
  );
}

function ToolCard({ tool, today }: { tool: Tool; today: string }) {
  return (
    <Card className="flex flex-col gap-2">
      <div className="flex items-start justify-between gap-2">
        <h3 className="font-medium">{tool.name}</h3>
        {tool.availableNow ? (
          <Badge tone="green">Available now</Badge>
        ) : (
          <Badge tone="amber">On loan</Badge>
        )}
      </div>
      <div className="flex flex-wrap gap-1">
        <Badge>{categoryLabel(tool.category)}</Badge>
        <Badge>{CONDITIONS[tool.condition]}</Badge>
      </div>
      {tool.description && (
        <p className="text-sm text-stone-700">{tool.description}</p>
      )}
      <p className="text-sm text-stone-500">
        Lent by {tool.isMine ? "you" : tool.ownerName}
        {tool.ownerTrusted && (
          <span className="ml-2">
            <Badge tone="green">Trusted Lender</Badge>
          </span>
        )}
      </p>
      {tool.bookings.length > 0 && (
        <p className="text-xs text-stone-500">
          Booked:{" "}
          {tool.bookings
            .map((b) => formatRange(b.startDate, b.endDate))
            .join(", ")}
        </p>
      )}
      {!tool.isMine && <BorrowForm toolId={tool._id} today={today} />}
    </Card>
  );
}

function BorrowForm({ toolId, today }: { toolId: Tool["_id"]; today: string }) {
  const requestLoan = useMutation(api.loans.request);
  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState(today);
  const [sent, setSent] = useState(false);
  const { pending, error, run } = useSubmit();

  if (sent) {
    return (
      <p className="mt-auto text-sm text-brand-700">
        Request sent. Track it under My requests.
      </p>
    );
  }
  return (
    <form
      className="mt-auto flex flex-wrap items-end gap-2 border-t border-stone-100 pt-3"
      onSubmit={async (event) => {
        event.preventDefault();
        if (await run(() => requestLoan({ toolId, startDate, endDate })))
          setSent(true);
      }}
    >
      <label className="grid gap-1 text-xs text-stone-600">
        From
        <input
          type="date"
          required
          min={today}
          value={startDate}
          onChange={(e) => {
            setStartDate(e.target.value);
            if (endDate < e.target.value) setEndDate(e.target.value);
          }}
        />
      </label>
      <label className="grid gap-1 text-xs text-stone-600">
        To
        <input
          type="date"
          required
          min={startDate}
          value={endDate}
          onChange={(e) => setEndDate(e.target.value)}
        />
      </label>
      <Button type="submit" disabled={pending}>
        Request to borrow
      </Button>
      <div className="w-full">
        <ErrorText message={error} />
      </div>
    </form>
  );
}
