import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { MAX_ATTEMPTS } from "./notifications";
import {
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  signRequest,
  verifyRequest,
} from "./lib/hmac";
import { day, drill, newBackend, signIn } from "./test.setup";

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

async function signedInit(
  method: "GET" | "POST",
  body = "",
  secret = N8N_SECRET,
) {
  const { timestamp, signature } = await signRequest(secret, body);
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

/** An approved loan that ended two days ago (the UI can't create one). */
async function seedOverdueLoan(t: ReturnType<typeof newBackend>) {
  const alice = await signIn(t, "Alice");
  const bob = await signIn(t, "Bob");
  return await t.run(async (ctx) => {
    const toolId = await ctx.db.insert("tools", {
      ...drill,
      ownerId: alice.userId,
      status: "active",
    });
    return await ctx.db.insert("loans", {
      toolId,
      ownerId: alice.userId,
      borrowerId: bob.userId,
      startDate: day(-6),
      endDate: day(-2),
      status: "approved",
    });
  });
}

describe("Convex HTTP endpoints for n8n", () => {
  test("unsigned and wrongly signed requests get a 401", async () => {
    const t = newBackend();
    expect((await t.fetch("/n8n/overdue-loans")).status).toBe(401);
    const wrongSecret = await signedInit("GET", "", "not-the-secret");
    expect((await t.fetch("/n8n/overdue-loans", wrongSecret)).status).toBe(401);
  });

  test("overdue endpoint returns only the fields the workflow needs", async () => {
    const t = newBackend();
    const loanId = await seedOverdueLoan(t);

    const response = await t.fetch(
      "/n8n/overdue-loans",
      await signedInit("GET"),
    );
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.asOf).toBe(day(0));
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

  test("reminder write-back is idempotent", async () => {
    const t = newBackend();
    const loanId = await seedOverdueLoan(t);
    const body = JSON.stringify({
      loanId,
      idempotencyKey: `reminder:${loanId}:${day(0)}`,
    });

    const first = await t.fetch(
      "/n8n/reminders",
      await signedInit("POST", body),
    );
    expect(await first.json()).toEqual({ ok: true, duplicate: false });
    // n8n retries the same request (e.g. it timed out waiting for our reply).
    const retry = await t.fetch(
      "/n8n/reminders",
      await signedInit("POST", body),
    );
    expect(await retry.json()).toEqual({ ok: true, duplicate: true });

    const events = await t.run((ctx) =>
      ctx.db.query("automationEvents").collect(),
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: "reminder_sent", loanId });

    // Already reminded today, so a re-run of the workflow skips this loan.
    const again = await t.fetch("/n8n/overdue-loans", await signedInit("GET"));
    expect((await again.json()).loans).toEqual([]);
  });

  test("write-back rejects keys that don't belong to the loan", async () => {
    const t = newBackend();
    const loanId = await seedOverdueLoan(t);
    const body = JSON.stringify({
      loanId,
      idempotencyKey: `reminder:someOtherLoan:${day(0)}`,
    });
    const response = await t.fetch(
      "/n8n/reminders",
      await signedInit("POST", body),
    );
    expect(response.status).toBe(400);
  });

  test("workflow failures from the n8n error workflow are recorded once", async () => {
    const t = newBackend();
    const body = JSON.stringify({
      executionId: "1234",
      workflowName: "LendLoop: overdue reminders",
      nodeName: "Fetch overdue loans",
      message: "connect ECONNREFUSED",
    });
    await t.fetch("/n8n/workflow-failures", await signedInit("POST", body));
    await t.fetch("/n8n/workflow-failures", await signedInit("POST", body));
    const events = await t.run((ctx) =>
      ctx.db.query("automationEvents").collect(),
    );
    expect(events).toHaveLength(1);
    expect(events[0].kind).toBe("workflow_failed");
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

  test("retries with backoff, then records a visible failure", async () => {
    vi.stubEnv("N8N_NOTIFY_WEBHOOK_URL", "https://n8n.test/webhook/lendloop");
    const fetchMock = vi.fn(async () => new Response("down", { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);

    const t = newBackend();
    const { bob } = await requestADrill(t);
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(fetchMock).toHaveBeenCalledTimes(MAX_ATTEMPTS);
    const [card] = await bob.as.query(api.loans.myRequests, {});
    expect(card.events).toHaveLength(1);
    expect(card.events[0].kind).toBe("notification_failed");
    expect(card.events[0].detail).toContain("HTTP 503");
  });

  test("without a webhook URL the skip is recorded, not silent", async () => {
    const t = newBackend();
    const { bob } = await requestADrill(t);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const [card] = await bob.as.query(api.loans.myRequests, {});
    expect(card.events[0].kind).toBe("notification_skipped");
  });
});
