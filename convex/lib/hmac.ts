// HMAC-SHA256 signing shared by both directions of the n8n integration.
//
//   signed string = `${timestamp}.${rawBody}`   (timestamp in Unix seconds,
//                                                rawBody is "" for a GET)
//   headers       = X-LendLoop-Timestamp, X-LendLoop-Signature (hex digest)
//
// The timestamp is inside the signed string, so it cannot be changed without
// breaking the signature, and requests older than the tolerance are rejected.
// That stops a captured request from being replayed later.

export const TIMESTAMP_HEADER = "X-LendLoop-Timestamp";
export const SIGNATURE_HEADER = "X-LendLoop-Signature";
export const TOLERANCE_SECONDS = 5 * 60;

const encoder = new TextEncoder();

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
  rawBody: string,
  nowMs: number = Date.now(),
): Promise<{ timestamp: string; signature: string }> {
  const timestamp = Math.floor(nowMs / 1000).toString();
  const signature = await hmacSha256Hex(secret, `${timestamp}.${rawBody}`);
  return { timestamp, signature };
}

export type VerifyResult =
  | { ok: true }
  | {
      ok: false;
      reason: "missing_headers" | "stale_timestamp" | "bad_signature";
    };

export async function verifyRequest(args: {
  secret: string;
  rawBody: string;
  timestamp: string | null;
  signature: string | null;
  nowMs?: number;
}): Promise<VerifyResult> {
  const { secret, rawBody, timestamp, signature } = args;
  if (!timestamp || !signature) return { ok: false, reason: "missing_headers" };

  const nowSeconds = Math.floor((args.nowMs ?? Date.now()) / 1000);
  const sentSeconds = Number(timestamp);
  if (
    !/^\d+$/.test(timestamp) ||
    Math.abs(nowSeconds - sentSeconds) > TOLERANCE_SECONDS
  ) {
    return { ok: false, reason: "stale_timestamp" };
  }

  const expected = await hmacSha256Hex(secret, `${timestamp}.${rawBody}`);
  if (!timingSafeEqual(expected, signature.toLowerCase())) {
    return { ok: false, reason: "bad_signature" };
  }
  return { ok: true };
}
