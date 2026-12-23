import { describe, expect, test } from "vitest";
import {
  TOLERANCE_SECONDS,
  signRequest,
  stringToSign,
  timingSafeEqual,
  verifyRequest,
} from "./lib/hmac";

const secret = "unit-test-secret";
const request = {
  method: "POST",
  path: "/n8n/reminders",
  rawBody: JSON.stringify({
    loanId: "abc",
    idempotencyKey: "reminder:abc:2026-01-31",
  }),
};
const now = Date.UTC(2026, 0, 31, 12, 0, 0);

/** Signs `request` at `sentAt`, then verifies it with any field overridden. */
async function check(
  overrides: Partial<Parameters<typeof verifyRequest>[0]> = {},
  sentAt = now,
  signingSecret = secret,
) {
  const { timestamp, signature } = await signRequest(
    signingSecret,
    request,
    sentAt,
  );
  return verifyRequest({
    secret,
    ...request,
    timestamp,
    signature,
    nowMs: now,
    ...overrides,
  });
}

describe("HMAC request signing", () => {
  test("signs timestamp, method, path and body", () => {
    expect(stringToSign("1700000000", request)).toBe(
      `1700000000.POST./n8n/reminders.${request.rawBody}`,
    );
  });

  test("accepts a correctly signed, fresh request", async () => {
    const { signature } = await signRequest(secret, request, now);
    expect(signature).toMatch(/^[0-9a-f]{64}$/);
    await expect(check()).resolves.toEqual({ ok: true });
  });

  test("rejects a bad signature", async () => {
    const { signature } = await signRequest(secret, request, now);
    const flipped = (signature[0] === "a" ? "b" : "a") + signature.slice(1);
    await expect(check({ signature: flipped })).resolves.toEqual({
      ok: false,
      reason: "bad_signature",
    });
  });

  test("rejects a request signed with a different secret", async () => {
    await expect(check({}, now, "other-secret")).resolves.toEqual({
      ok: false,
      reason: "bad_signature",
    });
  });

  test("rejects a tampered body", async () => {
    const rawBody = request.rawBody.replace("abc", "xyz");
    await expect(check({ rawBody })).resolves.toEqual({
      ok: false,
      reason: "bad_signature",
    });
  });

  test("rejects a signature replayed against another endpoint", async () => {
    await expect(check({ path: "/n8n/workflow-failures" })).resolves.toEqual({
      ok: false,
      reason: "bad_signature",
    });
    await expect(check({ method: "PUT" })).resolves.toEqual({
      ok: false,
      reason: "bad_signature",
    });
  });

  test("rejects a stale timestamp (replay protection)", async () => {
    const sentAt = now - (TOLERANCE_SECONDS + 1) * 1000;
    await expect(check({}, sentAt)).resolves.toEqual({
      ok: false,
      reason: "stale_timestamp",
    });
  });

  test("rejects a timestamp changed after signing", async () => {
    const { timestamp } = await signRequest(secret, request, now);
    const moved = String(Number(timestamp) + 1);
    await expect(check({ timestamp: moved })).resolves.toEqual({
      ok: false,
      reason: "bad_signature",
    });
  });

  test("rejects missing headers", async () => {
    await expect(check({ timestamp: null, signature: null })).resolves.toEqual({
      ok: false,
      reason: "missing_headers",
    });
  });

  test("timingSafeEqual compares whole strings", () => {
    expect(timingSafeEqual("abcd", "abcd")).toBe(true);
    expect(timingSafeEqual("abcd", "abce")).toBe(false);
    expect(timingSafeEqual("abcd", "abc")).toBe(false);
    expect(timingSafeEqual("", "a")).toBe(false);
  });
});
