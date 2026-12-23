import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { day, drill, newBackend, signIn, signInAdmin } from "./test.setup";

// Scheduled notifications stay queued under fake timers, so they never run
// in the background of these tests.
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("listings", () => {
  test("a non-owner cannot edit or delete someone else's listing", async () => {
    const t = newBackend();
    const alice = await signIn(t, "Alice");
    const bob = await signIn(t, "Bob");
    const toolId = await alice.as.mutation(api.tools.create, drill);

    await expect(
      bob.as.mutation(api.tools.update, { toolId, ...drill, name: "Mine now" }),
    ).rejects.toThrow(/only change your own listings/);
    await expect(bob.as.mutation(api.tools.remove, { toolId })).rejects.toThrow(
      /only remove your own listings/,
    );

    // The owner can do both.
    await alice.as.mutation(api.tools.update, {
      toolId,
      ...drill,
      name: "Drill",
    });
    await alice.as.mutation(api.tools.remove, { toolId });
    expect(await alice.as.query(api.tools.mine, {})).toEqual([]);
  });

  test("signed-out callers cannot create listings", async () => {
    const t = newBackend();
    await expect(t.mutation(api.tools.create, drill)).rejects.toThrow(
      /sign in/i,
    );
  });

  test("the public list exposes name and category only", async () => {
    const t = newBackend();
    const alice = await signIn(t, "Alice");
    await alice.as.mutation(api.tools.create, drill);

    const publicTools = await t.query(api.tools.listPublic, {}); // no identity
    expect(publicTools).toEqual([
      { name: drill.name, category: drill.category },
    ]);
    expect(Object.keys(publicTools[0]).sort()).toEqual(["category", "name"]);
  });
});

describe("admin role", () => {
  test("an admin can remove any listing; a regular user cannot", async () => {
    const t = newBackend();
    const alice = await signIn(t, "Alice");
    const bob = await signIn(t, "Bob");
    const admin = await signInAdmin(t, "Admin");
    const toolId = await alice.as.mutation(api.tools.create, drill);

    await expect(
      bob.as.mutation(api.tools.remove, { toolId }),
    ).rejects.toThrow();
    await admin.as.mutation(api.tools.remove, { toolId });
    expect(await t.query(api.tools.listPublic, {})).toEqual([]);
  });

  test("only an admin can mark a Trusted Lender", async () => {
    const t = newBackend();
    const alice = await signIn(t, "Alice");
    const bob = await signIn(t, "Bob");
    const admin = await signInAdmin(t, "Admin");

    await expect(
      bob.as.mutation(api.users.setTrustedLender, {
        userId: bob.userId,
        trusted: true,
      }),
    ).rejects.toThrow(/Admins only/);

    await admin.as.mutation(api.users.setTrustedLender, {
      userId: alice.userId,
      trusted: true,
    });
    const toolId = await alice.as.mutation(api.tools.create, drill);
    const tools = await bob.as.query(api.tools.list, { today: day(0) });
    expect(tools.find((tool) => tool._id === toolId)?.ownerTrusted).toBe(true);
  });

  test("admin-only views reject regular users", async () => {
    const t = newBackend();
    const bob = await signIn(t, "Bob");
    await expect(bob.as.query(api.loans.listForAdmin, {})).rejects.toThrow(
      /Admins only/,
    );
    await expect(bob.as.query(api.users.listForAdmin, {})).rejects.toThrow(
      /Admins only/,
    );
  });

  test("roles are set by user id; email lookup refuses unclear matches", async () => {
    const t = newBackend();
    const bob = await signIn(t, "Bob");

    const found = await t.query(internal.users.findByEmail, {
      email: "BOB@example.com",
    });
    expect(found).toMatchObject({ userId: bob.userId, name: "Bob" });
    await t.mutation(internal.users.setRole, {
      userId: found.userId,
      role: "admin",
    });
    expect(await bob.as.query(api.users.viewer, {})).toMatchObject({
      role: "admin",
    });

    await expect(
      t.query(internal.users.findByEmail, { email: "nobody@example.com" }),
    ).rejects.toThrow(/No user/);
    // Two rows with one email (e.g. two Clerk accounts): refuse, don't guess.
    await t.run((ctx) =>
      ctx.db.insert("users", {
        tokenIdentifier: "test|Bob2",
        name: "Bob 2",
        email: "bob@example.com",
        role: "user",
        trustedLender: false,
      }),
    );
    await expect(
      t.query(internal.users.findByEmail, { email: "bob@example.com" }),
    ).rejects.toThrow(/More than one/);
  });

  test("unverified email addresses are not stored", async () => {
    const t = newBackend();
    const uma = t.withIdentity({
      name: "Uma",
      email: "uma@example.com",
      emailVerified: false,
      tokenIdentifier: "test|Uma",
    });
    const userId = await uma.mutation(api.users.ensureViewer, {});
    const row = await t.run((ctx) => ctx.db.get("users", userId));
    expect(row?.email).toBeUndefined();
    await expect(
      t.query(internal.users.findByEmail, { email: "uma@example.com" }),
    ).rejects.toThrow(/No user/);
  });

  test("new users always start with the user role", async () => {
    const t = newBackend();
    const bob = await signIn(t, "Bob");
    expect(await bob.as.query(api.users.viewer, {})).toMatchObject({
      role: "user",
      trustedLender: false,
    });
  });
});

describe("borrow requests", () => {
  test("a user cannot approve or decline a request on someone else's tool", async () => {
    const t = newBackend();
    const alice = await signIn(t, "Alice");
    const bob = await signIn(t, "Bob");
    const carol = await signIn(t, "Carol");
    const toolId = await alice.as.mutation(api.tools.create, drill);
    const loanId = await bob.as.mutation(api.loans.request, {
      toolId,
      startDate: day(1),
      endDate: day(3),
    });

    for (const outsider of [bob, carol]) {
      await expect(
        outsider.as.mutation(api.loans.approve, { loanId }),
      ).rejects.toThrow(/Only the tool's owner/);
      await expect(
        outsider.as.mutation(api.loans.decline, { loanId }),
      ).rejects.toThrow(/Only the tool's owner/);
    }
    // Only the borrower may cancel their own request.
    await expect(
      carol.as.mutation(api.loans.cancel, { loanId }),
    ).rejects.toThrow(/Only the person who asked/);

    await alice.as.mutation(api.loans.approve, { loanId });
    const [incoming] = await alice.as.query(api.loans.incoming, {});
    expect(incoming.status).toBe("approved");
  });

  test("overlapping approved loans are rejected", async () => {
    const t = newBackend();
    const alice = await signIn(t, "Alice");
    const bob = await signIn(t, "Bob");
    const carol = await signIn(t, "Carol");
    const toolId = await alice.as.mutation(api.tools.create, drill);

    const first = await bob.as.mutation(api.loans.request, {
      toolId,
      startDate: day(2),
      endDate: day(5),
    });
    const second = await carol.as.mutation(api.loans.request, {
      toolId,
      startDate: day(5), // shares day 5 with the first request
      endDate: day(7),
    });

    await alice.as.mutation(api.loans.approve, { loanId: first });
    await expect(
      alice.as.mutation(api.loans.approve, { loanId: second }),
    ).rejects.toThrow(/overlap/);

    // New requests for booked days are refused up front, too.
    await expect(
      carol.as.mutation(api.loans.request, {
        toolId,
        startDate: day(4),
        endDate: day(4),
      }),
    ).rejects.toThrow(/already booked/);

    // Adjacent, non-overlapping dates are fine.
    await carol.as.mutation(api.loans.cancel, { loanId: second });
    const third = await carol.as.mutation(api.loans.request, {
      toolId,
      startDate: day(6),
      endDate: day(8),
    });
    await alice.as.mutation(api.loans.approve, { loanId: third });
  });

  test("date ranges are validated", async () => {
    const t = newBackend();
    const alice = await signIn(t, "Alice");
    const bob = await signIn(t, "Bob");
    const toolId = await alice.as.mutation(api.tools.create, drill);
    const ask = (startDate: string, endDate: string) =>
      bob.as.mutation(api.loans.request, { toolId, startDate, endDate });

    await expect(ask(day(3), day(1))).rejects.toThrow(/on or after/);
    await expect(ask(day(-5), day(-2))).rejects.toThrow(/in the past/);
    await expect(ask(day(1), day(40))).rejects.toThrow(/at most 30 days/);
    await expect(ask("2026-02-30", "2026-03-01")).rejects.toThrow(/Dates must/);
    await expect(
      alice.as.mutation(api.loans.request, {
        toolId,
        startDate: day(1),
        endDate: day(2),
      }),
    ).rejects.toThrow(/your own tool/);
  });

  test("only the lender can mark a loan returned", async () => {
    const t = newBackend();
    const alice = await signIn(t, "Alice");
    const bob = await signIn(t, "Bob");
    const toolId = await alice.as.mutation(api.tools.create, drill);
    const loanId = await bob.as.mutation(api.loans.request, {
      toolId,
      startDate: day(0),
      endDate: day(1),
    });
    await alice.as.mutation(api.loans.approve, { loanId });

    await expect(
      bob.as.mutation(api.loans.markReturned, { loanId }),
    ).rejects.toThrow(/Only the tool's owner/);
    await alice.as.mutation(api.loans.markReturned, { loanId });
    const [mine] = await bob.as.query(api.loans.myRequests, {});
    expect(mine.status).toBe("returned");
  });

  test("an owner cannot delete a tool that is lent out", async () => {
    const t = newBackend();
    const alice = await signIn(t, "Alice");
    const bob = await signIn(t, "Bob");
    const toolId = await alice.as.mutation(api.tools.create, drill);
    const loanId = await bob.as.mutation(api.loans.request, {
      toolId,
      startDate: day(0),
      endDate: day(1),
    });
    await alice.as.mutation(api.loans.approve, { loanId });
    await expect(
      alice.as.mutation(api.tools.remove, { toolId }),
    ).rejects.toThrow(/lent out/);
  });
});
