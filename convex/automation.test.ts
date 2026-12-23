import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { OVERDUE_BATCH_SIZE } from "./automation";
import { MAX_ATTEMPTS } from "./notifications";
import {
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  signRequest,
  verifyRequest,
} from "./lib/hmac";
import { day, drill, newBackend, signIn, signInAdmin } from "./test.setup";

const N8N_SECRET = "test-n8n-to-convex-secret"; // matches vitest.config.ts
const CONVEX_SECRET = "test-convex-to-n8n-secret";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** Request options signed the way the n8n workflows sign them. */
async function signedInit(
  method: "GET" | "POST",
  path: string,
  body = "",
  secret = N8N_SECRET,
) {
  const { timestamp, signature } = await signRequest(secret, {
    method,
    path,
    rawBody: body,
  });
  return {
    method,
    headers: {
      "Content-Type": "application/json",
      [TIMESTAMP_HEADER]: timestamp,
      [SIGNATURE_HEADER]: signature,
    },
    body: method === "GET" ? undefined : body,
  };
}

const OVERDUE = "/n8n/overdue-loans";
const REMINDERS = "/n8n/reminders";
const FAILURES = "/n8n/workflow-failures";

/**
 * Approved loans that ended two days ago (the UI can't create those). By
 * default they are due a reminder; pass a later date for ones already
 * reminded today.
 */
async function seedOverdueLoans(
  t: ReturnType<typeof newBackend>,
  count = 1,
  nextReminderOn = day(-1),
) {
  const alice = await signIn(t, "Alice");
  const bob = await signIn(t, "Bob");
  return await t.run(async (ctx) => {
    const toolId = await ctx.db.insert("tools", {
      ...drill,
      ownerId: alice.userId,
      status: "active",
    });
    const ids = [];
    for (let i = 0; i < count; i++) {
      ids.push(
        await ctx.db.insert("loans", {
          toolId,
          ownerId: alice.userId,
          borrowerId: bob.userId,
          startDate: day(-6),
          endDate: day(-2),
          status: "approved",
          nextReminderOn,
        }),
      );
    }
    return ids;
  });
}

describe("Convex HTTP endpoints for n8n", () => {
  test("unsigned and wrongly signed requests get a 401", async () => {
    const t = newBackend();
    expect((await t.fetch(OVERDUE)).status).toBe(401);
    const wrongSecret = await signedInit("GET", OVERDUE, "", "not-the-secret");
    expect((await t.fetch(OVERDUE, wrongSecret)).status).toBe(401);
  });

  test("a signature for one endpoint is rejected on another", async () => {
    const t = newBackend();
    const body = JSON.stringify({
      executionId: "1",
      workflowName: "x",
      message: "y",
    });
    const signedForFailures = await signedInit("POST", FAILURES, body);
    expect((await t.fetch(REMINDERS, signedForFailures)).status).toBe(401);
  });

  test("overdue endpoint returns only the fields the workflow needs", async () => {
    const t = newBackend();
    const [loanId] = await seedOverdueLoans(t);

    const response = await t.fetch(OVERDUE, await signedInit("GET", OVERDUE));
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.asOf).toBe(day(0));
    expect(data.hasMore).toBe(false);
    expect(data.loans).toEqual([
      {
        loanId,
        borrowerName: "Bob",
        borrowerEmail: "bob@example.com",
        toolName: drill.name,
        endDate: day(-2),
        daysOverdue: 2,
      },
    ]);
  });

  test("approving a loan schedules its first reminder", async () => {
    const t = newBackend();
    const alice = await signIn(t, "Alice");
    const bob = await signIn(t, "Bob");
    const toolId = await alice.as.mutation(api.tools.create, drill);
    const loanId = await bob.as.mutation(api.loans.request, {
      toolId,
      startDate: day(1),
      endDate: day(3),
    });
    await alice.as.mutation(api.loans.approve, { loanId });
    const loan = await t.run((ctx) => ctx.db.get("loans", loanId));
    expect(loan?.nextReminderOn).toBe(day(4));
  });

  test("loans already reminded today are not even read", async () => {
    const t = newBackend();
    // More already-reminded loans than one batch holds...
    await seedOverdueLoans(t, OVERDUE_BATCH_SIZE + 5, day(1));
    // ...and two that still need a reminder.
    const waiting = await t.run(async (ctx) => {
      const loans = await ctx.db.query("loans").take(2);
      for (const loan of loans) {
        await ctx.db.patch("loans", loan._id, { nextReminderOn: day(-1) });
      }
      return loans.map((loan) => loan._id);
    });

    const response = await t.fetch(OVERDUE, await signedInit("GET", OVERDUE));
    const data = await response.json();
    expect(
      data.loans.map((loan: { loanId: string }) => loan.loanId).sort(),
    ).toEqual([...waiting].sort());
    expect(data.hasMore).toBe(false);
  });

  test("works through a backlog bigger than one batch", async () => {
    const t = newBackend();
    const all = await seedOverdueLoans(t, OVERDUE_BATCH_SIZE + 3);

    // What the workflow does: fetch, write back each reminder, repeat
    // while hasMore.
    const reminded = new Set<string>();
    let hasMore = true;
    let rounds = 0;
    while (hasMore) {
      rounds++;
      const response = await t.fetch(OVERDUE, await signedInit("GET", OVERDUE));
      const data = await response.json();
      expect(data.loans.length).toBeLessThanOrEqual(OVERDUE_BATCH_SIZE);
      for (const { loanId } of data.loans as { loanId: string }[]) {
        expect(reminded.has(loanId)).toBe(false);
        reminded.add(loanId);
        const body = JSON.stringify({
          loanId,
          idempotencyKey: `reminder:${loanId}:${data.asOf}`,
        });
        await t.fetch(REMINDERS, await signedInit("POST", REMINDERS, body));
      }
      hasMore = data.hasMore;
    }
    expect(rounds).toBe(2);
    expect(reminded.size).toBe(all.length);
  });

  test("borrowers without a verified email are skipped once and logged", async () => {
    const t = newBackend();
    const [loanId] = await seedOverdueLoans(t);
    await t.run(async (ctx) => {
      const loan = await ctx.db.get("loans", loanId);
      await ctx.db.patch("users", loan!.borrowerId, { email: undefined });
    });

    for (let i = 0; i < 2; i++) {
      const response = await t.fetch(OVERDUE, await signedInit("GET", OVERDUE));
      expect((await response.json()).loans).toEqual([]);
    }
    const [loan, events] = await t.run(async (ctx) => [
      await ctx.db.get("loans", loanId),
      await ctx.db.query("automationEvents").collect(),
    ]);
    // Moved to tomorrow, so the second call did not read it again.
    expect(loan?.nextReminderOn).toBe(day(1));
    expect(events.map((event) => event.kind)).toEqual(["reminder_skipped"]);
  });

  test("reminder write-back is idempotent", async () => {
    const t = newBackend();
    const [loanId] = await seedOverdueLoans(t);
    const body = JSON.stringify({
      loanId,
      idempotencyKey: `reminder:${loanId}:${day(0)}`,
    });

    const first = await t.fetch(
      REMINDERS,
      await signedInit("POST", REMINDERS, body),
    );
    expect(await first.json()).toEqual({ ok: true, duplicate: false });
    // n8n retries the same request (e.g. it timed out waiting for our reply).
    const retry = await t.fetch(
      REMINDERS,
      await signedInit("POST", REMINDERS, body),
    );
    expect(await retry.json()).toEqual({ ok: true, duplicate: true });

    const events = await t.run((ctx) =>
      ctx.db.query("automationEvents").collect(),
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: "reminder_sent", loanId });

    // Already reminded today, so a re-run of the workflow skips this loan.
    const again = await t.fetch(OVERDUE, await signedInit("GET", OVERDUE));
    expect((await again.json()).loans).toEqual([]);
  });

  test("write-back rejects keys that don't belong to the loan", async () => {
    const t = newBackend();
    const [loanId] = await seedOverdueLoans(t);
    const body = JSON.stringify({
      loanId,
      idempotencyKey: `reminder:someOtherLoan:${day(0)}`,
    });
    const response = await t.fetch(
      REMINDERS,
      await signedInit("POST", REMINDERS, body),
    );
    expect(response.status).toBe(400);
  });

  test("repeated workflow failures with one key are recorded once", async () => {
    const t = newBackend();
    // The error workflow keys failures by workflow + node + hour.
    for (const executionId of ["1234", "1235"]) {
      const body = JSON.stringify({
        failureKey: "LendLoopRemind01:Fetch overdue loans:2026-01-31T08",
        workflowName: "LendLoop: overdue reminders",
        nodeName: "Fetch overdue loans",
        executionId,
        message: "connect ECONNREFUSED",
      });
      const response = await t.fetch(
        FAILURES,
        await signedInit("POST", FAILURES, body),
      );
      expect(response.status).toBe(200);
    }
    const events = await t.run((ctx) =>
      ctx.db.query("automationEvents").collect(),
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: "workflow_failed",
      detail:
        "LendLoop: overdue reminders / Fetch overdue loans: connect ECONNREFUSED (n8n execution 1234)",
    });
  });
});

describe("request notifications to n8n", () => {
  async function requestADrill(t: ReturnType<typeof newBackend>) {
    const alice = await signIn(t, "Alice");
    const bob = await signIn(t, "Bob");
    const toolId = await alice.as.mutation(api.tools.create, drill);
    const loanId: Id<"loans"> = await bob.as.mutation(api.loans.request, {
      toolId,
      startDate: day(1),
      endDate: day(2),
    });
    return { alice, bob, loanId };
  }

  test("sends a signed, minimal payload to the owner and records it", async () => {
    vi.stubEnv("N8N_NOTIFY_WEBHOOK_URL", "https://n8n.test/webhook/lendloop");
    const fetchMock = vi.fn<
      (url: string, init: RequestInit) => Promise<Response>
    >(async () => new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const t = newBackend();
    const { alice, loanId } = await requestADrill(t);
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://n8n.test/webhook/lendloop");

    const rawBody = init.body as string;
    const headers = init.headers as Record<string, string>;
    await expect(
      verifyRequest({
        secret: CONVEX_SECRET,
        method: "POST",
        path: "/webhook/lendloop",
        rawBody,
        timestamp: headers[TIMESTAMP_HEADER],
        signature: headers[SIGNATURE_HEADER],
      }),
    ).resolves.toEqual({ ok: true });

    // Data minimisation: exactly these fields, and only the recipient's email.
    const payload = JSON.parse(rawBody);
    expect(Object.keys(payload).sort()).toEqual([
      "endDate",
      "event",
      "eventId",
      "otherPartyName",
      "recipient",
      "startDate",
      "toolName",
    ]);
    expect(payload).toMatchObject({
      event: "request_created",
      eventId: `${loanId}:requested`,
      recipient: { name: "Alice", email: "alice@example.com" },
      otherPartyName: "Bob",
    });
    expect(rawBody).not.toContain("bob@example.com");

    const [card] = await alice.as.query(api.loans.incoming, {});
    expect(card.events.map((event) => event.kind)).toEqual([
      "notification_sent",
    ]);
  });

  test("retries with backoff, then records a failure only admins can read", async () => {
    vi.stubEnv("N8N_NOTIFY_WEBHOOK_URL", "https://n8n.test/webhook/lendloop");
    const fetchMock = vi.fn(async () => new Response("down", { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);

    const t = newBackend();
    const { bob } = await requestADrill(t);
    const admin = await signInAdmin(t, "Admin");
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(fetchMock).toHaveBeenCalledTimes(MAX_ATTEMPTS);
    // The borrower sees that it failed, not why.
    const [card] = await bob.as.query(api.loans.myRequests, {});
    expect(card.events).toHaveLength(1);
    expect(card.events[0].kind).toBe("notification_failed");
    expect(card.events[0].detail).toBeUndefined();
    // Admins see a fixed, non-sensitive reason.
    const [adminCard] = await admin.as.query(api.loans.listForAdmin, {});
    expect(adminCard.events[0].detail).toBe(
      `n8n returned HTTP 503 (gave up after ${MAX_ATTEMPTS} attempts)`,
    );
  });

  test.each([
    [
      new TypeError("getaddrinfo ENOTFOUND n8n.internal.example"),
      "n8n unreachable",
    ],
    [
      new DOMException("The operation timed out.", "TimeoutError"),
      "n8n timed out",
    ],
  ])("maps raw errors to fixed messages (%s)", async (error, expected) => {
    vi.stubEnv("N8N_NOTIFY_WEBHOOK_URL", "https://n8n.test/webhook/lendloop");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw error;
      }),
    );
    const t = newBackend();
    await requestADrill(t);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const [event] = await t.run((ctx) =>
      ctx.db.query("automationEvents").collect(),
    );
    expect(event.detail).toBe(
      `${expected} (gave up after ${MAX_ATTEMPTS} attempts)`,
    );
    expect(event.detail).not.toContain("internal.example");
  });

  test("without a webhook URL the skip is recorded, not silent", async () => {
    const t = newBackend();
    const { bob } = await requestADrill(t);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const [card] = await bob.as.query(api.loans.myRequests, {});
    expect(card.events[0].kind).toBe("notification_skipped");
  });

  test("users without a verified email are not notified", async () => {
    vi.stubEnv("N8N_NOTIFY_WEBHOOK_URL", "https://n8n.test/webhook/lendloop");
    const fetchMock = vi.fn(async () => new Response("ok"));
    vi.stubGlobal("fetch", fetchMock);

    const t = newBackend();
    const owner = t.withIdentity({
      name: "Uma",
      email: "uma@example.com",
      emailVerified: false,
      tokenIdentifier: "test|Uma",
    });
    await owner.mutation(api.users.ensureViewer, {});
    const bob = await signIn(t, "Bob");
    const toolId = await owner.mutation(api.tools.create, drill);
    await bob.as.mutation(api.loans.request, {
      toolId,
      startDate: day(1),
      endDate: day(2),
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(fetchMock).not.toHaveBeenCalled();
    const [card] = await owner.query(api.loans.incoming, {});
    expect(card.events[0].kind).toBe("notification_skipped");
  });
});
