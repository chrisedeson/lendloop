"use client";

import { SignInButton, UserButton } from "@clerk/nextjs";
import { Authenticated, Unauthenticated, useQuery } from "convex/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { api } from "@/convex/_generated/api";
import { Badge, Button } from "./ui";

const LINKS = [
  { href: "/tools", label: "Browse tools" },
  { href: "/my/listings", label: "My listings" },
  { href: "/my/requests", label: "My requests" },
  { href: "/my/incoming", label: "Incoming requests" },
];

export default function Header() {
  return (
    <header className="border-b border-stone-200 bg-white">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
        <Link href="/" className="text-lg font-bold text-brand-700">
          LendLoop
        </Link>
        <Authenticated>
          <Nav />
        </Authenticated>
        <div className="ml-auto flex items-center gap-3">
          <Unauthenticated>
            <SignInButton mode="modal">
              <Button>Sign in</Button>
            </SignInButton>
          </Unauthenticated>
          <Authenticated>
            <ViewerBadges />
            <UserButton />
          </Authenticated>
        </div>
      </div>
    </header>
  );
}

function Nav() {
  const pathname = usePathname();
  const viewer = useQuery(api.users.viewer);
  const links =
    viewer?.role === "admin"
      ? [...LINKS, { href: "/admin", label: "Admin" }]
      : LINKS;
  return (
    <nav className="flex flex-wrap gap-1 text-sm">
      {links.map((link) => (
        <Link
          key={link.href}
          href={link.href}
          className={`rounded-md px-2 py-1 ${
            pathname === link.href
              ? "bg-brand-50 font-medium text-brand-800"
              : "text-stone-600 hover:bg-stone-100"
          }`}
        >
          {link.label}
        </Link>
      ))}
    </nav>
  );
}

function ViewerBadges() {
  const viewer = useQuery(api.users.viewer);
  if (!viewer) return null;
  return (
    <span className="flex gap-1">
      {viewer.trustedLender && <Badge tone="green">Trusted Lender</Badge>}
      {viewer.role === "admin" && <Badge tone="blue">Admin</Badge>}
    </span>
  );
}
