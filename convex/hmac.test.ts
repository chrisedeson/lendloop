import { describe, expect, test } from "vitest";
import {
  TOLERANCE_SECONDS,
  signRequest,
  timingSafeEqual,
  verifyRequest,
} from "./lib/hmac";

const secret = "unit-test-secret";
const body = JSON.stringify({
  loanId: "abc",
  idempotencyKey: "reminder:abc:2026-01-31",
});
const now = Date.UTC(2026, 0, 31, 12, 0, 0);

describe("HMAC request signing", () => {
  test("accepts a correctly signed, fresh request", async () => {
    const { timestamp, signature } = await signRequest(secret, body, now);
    expect(signature).toMatch(/^[0-9a-f]{64}$/);
    await expect(
      verifyRequest({
        secret,
        rawBody: body,
        timestamp,
        signature,
        nowMs: now,
      }),
    ).resolves.toEqual({ ok: true });
  });

  test("rejects a bad signature", async () => {
    const { timestamp, signature } = await signRequest(secret, body, now);
    const flipped = (signature[0] === "a" ? "b" : "a") + signature.slice(1);
    await expect(
      verifyRequest({
        secret,
        rawBody: body,
        timestamp,
        signature: flipped,
        nowMs: now,
      }),
    ).resolves.toEqual({ ok: false, reason: "bad_signature" });
  });

  test("rejects a request signed with a different secret", async () => {
    const { timestamp, signature } = await signRequest(
      "other-secret",
      body,
      now,
    );
    await expect(
      verifyRequest({
        secret,
        rawBody: body,
        timestamp,
        signature,
        nowMs: now,
      }),
    ).resolves.toEqual({ ok: false, reason: "bad_signature" });
  });

  test("rejects a tampered body", async () => {
    const { timestamp, signature } = await signRequest(secret, body, now);
    const tampered = body.replace("abc", "xyz");
    await expect(
      verifyRequest({
        secret,
        rawBody: tampered,
        timestamp,
        signature,
        nowMs: now,
      }),
    ).resolves.toEqual({ ok: false, reason: "bad_signature" });
  });

  test("rejects a stale timestamp (replay protection)", async () => {
    const sentAt = now - (TOLERANCE_SECONDS + 1) * 1000;
    const { timestamp, signature } = await signRequest(secret, body, sentAt);
    await expect(
      verifyRequest({
        secret,
        rawBody: body,
        timestamp,
        signature,
        nowMs: now,
      }),
    ).resolves.toEqual({ ok: false, reason: "stale_timestamp" });
  });

  test("rejects a timestamp changed after signing", async () => {
    const { timestamp, signature } = await signRequest(secret, body, now);
    const moved = String(Number(timestamp) + 1);
    await expect(
      verifyRequest({
        secret,
        rawBody: body,
        timestamp: moved,
        signature,
        nowMs: now,
      }),
    ).resolves.toEqual({ ok: false, reason: "bad_signature" });
  });

  test("rejects missing headers", async () => {
    await expect(
      verifyRequest({
        secret,
        rawBody: body,
        timestamp: null,
        signature: null,
        nowMs: now,
      }),
    ).resolves.toEqual({ ok: false, reason: "missing_headers" });
  });

  test("timingSafeEqual compares whole strings", () => {
    expect(timingSafeEqual("abcd", "abcd")).toBe(true);
    expect(timingSafeEqual("abcd", "abce")).toBe(false);
    expect(timingSafeEqual("abcd", "abc")).toBe(false);
    expect(timingSafeEqual("", "a")).toBe(false);
  });
});
