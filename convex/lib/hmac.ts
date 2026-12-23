// HMAC-SHA256 signing shared by both directions of the n8n integration.
//
//   signed string = `${timestamp}.${METHOD}.${path}.${rawBody}`
//                   timestamp: Unix seconds; path: URL path without query;
//                   rawBody: the exact bytes sent ("" for a GET)
//   headers       = X-LendLoop-Timestamp, X-LendLoop-Signature (hex digest)
//
// Everything that decides what a request does is inside the signature: the
// body, which endpoint it targets (method + path), and when it was sent. A
// captured signature cannot be moved to another endpoint, and requests
// older than the tolerance are rejected, which limits replays.

export const TIMESTAMP_HEADER = "X-LendLoop-Timestamp";
export const SIGNATURE_HEADER = "X-LendLoop-Signature";
export const TOLERANCE_SECONDS = 5 * 60;

export type SignedParts = { method: string; path: string; rawBody: string };

const encoder = new TextEncoder();

export function stringToSign(timestamp: string, parts: SignedParts): string {
  return `${timestamp}.${parts.method.toUpperCase()}.${parts.path}.${parts.rawBody}`;
}

export async function hmacSha256Hex(
  secret: string,
  message: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(message),
  );
  return Array.from(new Uint8Array(signature), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * Compares two strings without returning early on the first difference, so
 * response timing does not reveal how much of a guessed signature was right.
 */
export function timingSafeEqual(a: string, b: string): boolean {
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  // Length is not secret here (a hex SHA-256 digest is always 64 chars).
  let diff = left.length ^ right.length;
  for (let i = 0; i < left.length; i++) {
    diff |= left[i] ^ (right[i] ?? 0);
  }
  return diff === 0;
}

export async function signRequest(
  secret: string,
  parts: SignedParts,
  nowMs: number = Date.now(),
): Promise<{ timestamp: string; signature: string }> {
  const timestamp = Math.floor(nowMs / 1000).toString();
  const signature = await hmacSha256Hex(secret, stringToSign(timestamp, parts));
  return { timestamp, signature };
}

export type VerifyResult =
  | { ok: true }
  | {
      ok: false;
      reason: "missing_headers" | "stale_timestamp" | "bad_signature";
    };

export async function verifyRequest(
  args: SignedParts & {
    secret: string;
    timestamp: string | null;
    signature: string | null;
    nowMs?: number;
  },
): Promise<VerifyResult> {
  const { secret, timestamp, signature } = args;
  if (!timestamp || !signature) return { ok: false, reason: "missing_headers" };

  const nowSeconds = Math.floor((args.nowMs ?? Date.now()) / 1000);
  if (
    !/^\d+$/.test(timestamp) ||
    Math.abs(nowSeconds - Number(timestamp)) > TOLERANCE_SECONDS
  ) {
    return { ok: false, reason: "stale_timestamp" };
  }

  const expected = await hmacSha256Hex(secret, stringToSign(timestamp, args));
  if (!timingSafeEqual(expected, signature.toLowerCase())) {
    return { ok: false, reason: "bad_signature" };
  }
  return { ok: true };
}
