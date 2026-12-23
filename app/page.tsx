"use client";

import { SignInButton } from "@clerk/nextjs";
import { Authenticated, Unauthenticated, useQuery } from "convex/react";
import Link from "next/link";
import { Badge, Button, Empty, Loading } from "@/components/ui";
import { api } from "@/convex/_generated/api";
import { categoryLabel } from "@/lib/format";

export default function HomePage() {
  // Public query: names and categories only, no owner details.
  const tools = useQuery(api.tools.listPublic);

  return (
    <div className="space-y-10">
      <section className="py-8 text-center">
        <h1 className="text-4xl font-bold tracking-tight text-brand-800">
          LendLoop
        </h1>
        <p className="mt-3 text-lg text-stone-600">
          Borrow what you need. Lend what you don&apos;t.
        </p>
        <div className="mt-6">
          <Unauthenticated>
            <SignInButton mode="modal">
              <Button className="px-5 py-2.5 text-base">
                Sign in to lend or borrow
              </Button>
            </SignInButton>
          </Unauthenticated>
          <Authenticated>
            <Link
              href="/tools"
              className="inline-flex rounded-md bg-brand-700 px-5 py-2.5 font-medium text-white hover:bg-brand-800"
            >
              Browse tools
            </Link>
          </Authenticated>
        </div>
      </section>

      <section>
        <h2 className="mb-3 text-lg font-semibold">
          Tools in the neighborhood
        </h2>
        {tools === undefined ? (
          <Loading />
        ) : tools.length === 0 ? (
          <Empty>No tools listed yet. Be the first to lend one.</Empty>
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {tools.map((tool, index) => (
              <li
                // The public query returns no ids on purpose.
                key={`${tool.name}-${index}`}
                className="flex items-center justify-between rounded-lg border border-stone-200 bg-white px-4 py-3"
              >
                <span className="font-medium">{tool.name}</span>
                <Badge>{categoryLabel(tool.category)}</Badge>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
