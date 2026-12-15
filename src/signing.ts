import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

// Request signing of the store contract ("Signing" in the contract). RisoBuddy signs every
// request; the connector checks the signature before it reads the body.

export const TIMESTAMP_HEADER = 'X-RisoBuddy-Timestamp';
export const SIGNATURE_HEADER = 'X-RisoBuddy-Signature';
export const MAX_CLOCK_SKEW_S = 300;

export type RawBody = string | Uint8Array;

// The five signed lines. `path` starts at /risobuddy/ and includes the query string, without
// any platform prefix.
export function signedString(
  timestamp: number,
  method: string,
  path: string,
  rawBody: RawBody = '',
): string {
  const bodyHash = createHash('sha256').update(rawBody).digest('hex');
  return ['v1', String(timestamp), method.toUpperCase(), path, bodyHash].join('\n');
}

export function sign(
  secret: string,
  timestamp: number,
  method: string,
  path: string,
  rawBody: RawBody = '',
): string {
  const mac = createHmac('sha256', secret)
    .update(signedString(timestamp, method, path, rawBody))
    .digest('hex');
  return `v1=${mac}`;
}

// Any of the secrets (two during a rotation), a timestamp within five minutes, and a
// constant-time comparison.
export function verify(options: {
  secrets: readonly string[];
  signature: string | undefined;
  timestamp: string | undefined;
  method: string;
  path: string;
  rawBody: RawBody;
  // Unix seconds; for tests.
  now?: number;
}): boolean {
  const timestamp = Number(options.timestamp);
  const now = options.now ?? Math.floor(Date.now() / 1000);
  if (!options.timestamp || !Number.isInteger(timestamp)) return false;
  if (Math.abs(now - timestamp) > MAX_CLOCK_SKEW_S) return false;
  const given = Buffer.from(options.signature ?? '');
  let valid = false;
  // Every secret is tried, so the time taken does not tell which one matched.
  for (const secret of options.secrets) {
    if (!secret) continue;
    const expected = Buffer.from(
      sign(secret, timestamp, options.method, options.path, options.rawBody),
    );
    if (given.length === expected.length && timingSafeEqual(given, expected)) valid = true;
  }
  return valid;
}
