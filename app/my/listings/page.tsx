"use client";

import type { FunctionReturnType } from "convex/server";
import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import SignedInOnly from "@/components/SignedInOnly";
import ToolForm from "@/components/ToolForm";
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
import { CONDITIONS } from "@/convex/lib/constants";
import { categoryLabel } from "@/lib/format";
import { useSubmit } from "@/lib/useSubmit";

type MyTool = FunctionReturnType<typeof api.tools.mine>[number];

export default function MyListingsPage() {
  return (
    <SignedInOnly>
      <PageTitle title="My listings" subtitle="Tools you are happy to lend." />
      <MyListings />
    </SignedInOnly>
  );
}

function MyListings() {
  const tools = useQuery(api.tools.mine);
  const createTool = useMutation(api.tools.create);

  return (
    <div className="space-y-6">
      <Card>
        <h2 className="mb-3 font-medium">List a tool</h2>
        <ToolForm
          submitLabel="List tool"
          onSubmit={(tool) => createTool(tool)}
        />
      </Card>
      {tools === undefined ? (
        <Loading />
      ) : tools.length === 0 ? (
        <Empty>You haven&apos;t listed anything yet.</Empty>
      ) : (
        <div className="space-y-3">
          {tools.map((tool) => (
            <ListingRow key={tool._id} tool={tool} />
          ))}
        </div>
      )}
    </div>
  );
}

function ListingRow({ tool }: { tool: MyTool }) {
  const updateTool = useMutation(api.tools.update);
  const removeTool = useMutation(api.tools.remove);
  const [editing, setEditing] = useState(false);
  const { pending, error, run } = useSubmit();

  if (editing) {
    return (
      <Card>
        <ToolForm
          initial={{
            name: tool.name,
            category: tool.category,
            condition: tool.condition,
            description: tool.description,
          }}
          submitLabel="Save changes"
          onSubmit={async (changes) => {
            await updateTool({ toolId: tool._id, ...changes });
            setEditing(false);
          }}
          onCancel={() => setEditing(false)}
        />
      </Card>
    );
  }

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h3 className="font-medium">{tool.name}</h3>
          <div className="flex flex-wrap gap-1">
            <Badge>{categoryLabel(tool.category)}</Badge>
            <Badge>{CONDITIONS[tool.condition]}</Badge>
            {tool.hasPendingRequests && (
              <Badge tone="amber">Has requests</Badge>
            )}
            {tool.hasApprovedLoans && (
              <Badge tone="green">Lent out or booked</Badge>
            )}
          </div>
          {tool.description && (
            <p className="text-sm text-stone-600">{tool.description}</p>
          )}
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => setEditing(true)}>
            Edit
          </Button>
          <Button
            variant="danger"
            disabled={pending}
            onClick={() => {
              if (
                confirm(
                  `Delete "${tool.name}"? Pending requests will be cancelled.`,
                )
              ) {
                void run(() => removeTool({ toolId: tool._id }));
              }
            }}
          >
            Delete
          </Button>
        </div>
      </div>
      <div className="mt-2">
        <ErrorText message={error} />
      </div>
    </Card>
  );
}
