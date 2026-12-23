"use client";

import { useState } from "react";
import {
  CATEGORIES,
  CONDITIONS,
  LIMITS,
  type Category,
  type Condition,
} from "@/convex/lib/constants";
import { useSubmit } from "@/lib/useSubmit";
import { Button, ErrorText } from "./ui";

export type ToolInput = {
  name: string;
  category: Category;
  condition: Condition;
  description: string;
};

const EMPTY: ToolInput = {
  name: "",
  category: "power_tools",
  condition: "good",
  description: "",
};

/** Used both to list a new tool and to edit an existing one. */
export default function ToolForm({
  initial = EMPTY,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial?: ToolInput;
  submitLabel: string;
  onSubmit: (tool: ToolInput) => Promise<unknown>;
  onCancel?: () => void;
}) {
  const [tool, setTool] = useState<ToolInput>(initial);
  const { pending, error, run } = useSubmit();
  const set = <K extends keyof ToolInput>(key: K, value: ToolInput[K]) =>
    setTool((current) => ({ ...current, [key]: value }));

  return (
    <form
      className="grid gap-3 sm:grid-cols-2"
      onSubmit={async (event) => {
        event.preventDefault();
        if (await run(() => onSubmit(tool))) {
          if (initial === EMPTY) setTool(EMPTY);
        }
      }}
    >
      <label className="grid gap-1 text-sm sm:col-span-2">
        Name
        <input
          required
          minLength={LIMITS.toolName.min}
          maxLength={LIMITS.toolName.max}
          value={tool.name}
          onChange={(e) => set("name", e.target.value)}
          placeholder="e.g. Cordless drill"
        />
      </label>
      <label className="grid gap-1 text-sm">
        Category
        <select
          value={tool.category}
          onChange={(e) => set("category", e.target.value as Category)}
        >
          {Object.entries(CATEGORIES).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="grid gap-1 text-sm">
        Condition
        <select
          value={tool.condition}
          onChange={(e) => set("condition", e.target.value as Condition)}
        >
          {Object.entries(CONDITIONS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="grid gap-1 text-sm sm:col-span-2">
        Short description
        <textarea
          rows={2}
          maxLength={LIMITS.description.max}
          value={tool.description}
          onChange={(e) => set("description", e.target.value)}
          placeholder="What's included, any quirks"
        />
      </label>
      <div className="flex items-center gap-2 sm:col-span-2">
        <Button type="submit" disabled={pending}>
          {submitLabel}
        </Button>
        {onCancel && (
          <Button type="button" variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <ErrorText message={error} />
      </div>
    </form>
  );
}
