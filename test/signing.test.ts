import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { sign, verify } from '../src/signing.ts';
import { signedString } from '../src/signing.ts';

// Values computed independently with Python (hashlib, hmac). The same file is used by the
// RisoBuddy backend and should be used by connectors in other languages.
const { vectors } = JSON.parse(
  readFileSync(new URL('../src/testing/signing-vectors.json', import.meta.url), 'utf8'),
) as {
  vectors: Array<{
    name: string;
    secret: string;
    timestamp: number;
    method: string;
    path: string;
    body: string;
    signedString: string;
    signature: string;
  }>;
};

describe('signing', () => {
  for (const v of vectors) {
    it(`matches the shared value: ${v.name}`, () => {
      assert.equal(signedString(v.timestamp, v.method, v.path, v.body), v.signedString);
      assert.equal(sign(v.secret, v.timestamp, v.method, v.path, v.body), v.signature);
      // Bytes and text give the same signature.
      assert.equal(sign(v.secret, v.timestamp, v.method, v.path, Buffer.from(v.body)), v.signature);
    });
  }

  it('verifies with either secret during a rotation, only within five minutes', () => {
    const now = 1_700_000_000;
    const request = { method: 'POST', path: '/risobuddy/v1/orders/quote', rawBody: '{"items":[]}' };
    const signature = sign('old', now, request.method, request.path, request.rawBody);
    const check = (overrides: Partial<Parameters<typeof verify>[0]>) =>
      verify({
        secrets: ['new', 'old'],
        signature,
        timestamp: String(now),
        now,
        ...request,
        ...overrides,
      });

    assert.equal(check({}), true);
    assert.equal(check({ secrets: ['new'] }), false);
    assert.equal(check({ secrets: ['', 'new'] }), false);
    assert.equal(check({ rawBody: '{"items":[1]}' }), false);
    assert.equal(check({ path: '/risobuddy/v1/orders' }), false);
    assert.equal(check({ now: now + 301 }), false);
    assert.equal(check({ now: now - 301 }), false);
    assert.equal(check({ timestamp: undefined }), false);
    assert.equal(check({ signature: undefined }), false);
  });
});
