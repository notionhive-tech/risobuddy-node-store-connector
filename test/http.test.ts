import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import { risobuddyFetchHandler, risobuddyMiddleware, sign } from '../src/index.ts';
import { shopAdapter } from '../example/shop-adapter.ts';
import { SECRET } from './helpers.ts';

const adapter = shopAdapter('https://shop.example');

function signedHeaders(method: string, path: string, body = '') {
  const timestamp = Math.floor(Date.now() / 1000);
  return {
    'X-RisoBuddy-Timestamp': String(timestamp),
    'X-RisoBuddy-Signature': sign(SECRET, timestamp, method, path, body),
  };
}

async function serve(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

describe('Node middleware', () => {
  it('serves the routes under a mount path and passes other requests on', async () => {
    const middleware = risobuddyMiddleware({ secret: SECRET, adapter });
    const server = await serve((req, res) => {
      // As Express does for app.use('/api', ...): url without the mount, originalUrl with it.
      const original = req.url ?? '/';
      Object.assign(req, { originalUrl: original, url: original.replace(/^\/api/, '') });
      void middleware(req, res, () => res.writeHead(418).end());
    });
    try {
      const body = JSON.stringify({ query: 'polo' });
      const search = await fetch(`${server.url}/api/risobuddy/v1/products/search`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...signedHeaders('POST', '/risobuddy/v1/products/search', body),
        },
        body,
      });
      assert.equal(search.status, 200);
      assert.equal(
        ((await search.json()) as { products: Array<{ id: string }> }).products[0]?.id,
        '102',
      );
      assert.equal((await fetch(`${server.url}/api/products`)).status, 418);
    } finally {
      await server.close();
    }
  });

  it('uses a raw body kept by a body parser, and explains a parsed one', async () => {
    const errors: unknown[] = [];
    const middleware = risobuddyMiddleware({
      secret: SECRET,
      adapter,
      onError: (e) => errors.push(e),
    });
    const server = await serve((req, res) => {
      let raw = '';
      req.on('data', (c: Buffer) => (raw += c));
      req.on('end', () => {
        // Like express.json(): the stream is read and req.body is an object.
        Object.assign(req, { body: JSON.parse(raw || '{}') });
        if (req.headers['x-keep-raw']) Object.assign(req, { rawBody: Buffer.from(raw) });
        void middleware(req, res);
      });
    });
    try {
      const body = JSON.stringify({ query: '' });
      const init = (keep: boolean): RequestInit => ({
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(keep && { 'X-Keep-Raw': '1' }),
          ...signedHeaders('POST', '/risobuddy/v1/products/search', body),
        },
        body,
      });
      assert.equal(
        (await fetch(`${server.url}/risobuddy/v1/products/search`, init(true))).status,
        200,
      );
      const parsed = await fetch(`${server.url}/risobuddy/v1/products/search`, init(false));
      assert.equal(parsed.status, 500);
      assert.match(String(errors[0]), /before express\.json\(\)/);
    } finally {
      await server.close();
    }
  });

  it('refuses bodies over 64 KB', async () => {
    const middleware = risobuddyMiddleware({ secret: SECRET, adapter });
    const server = await serve((req, res) => void middleware(req, res));
    try {
      const body = JSON.stringify({ query: 'x'.repeat(70_000) });
      const response = await fetch(`${server.url}/risobuddy/v1/products/search`, {
        method: 'POST',
        headers: signedHeaders('POST', '/risobuddy/v1/products/search', body),
        body,
      });
      assert.equal(response.status, 400);
    } finally {
      await server.close();
    }
  });
});

describe('Fetch handler', () => {
  it('answers Fetch API requests', async () => {
    const handler = risobuddyFetchHandler({ secret: SECRET, adapter });
    const ok = await handler(
      new Request('https://shop.example/risobuddy/v1/products/101/similar?limit=1', {
        headers: signedHeaders('GET', '/risobuddy/v1/products/101/similar?limit=1'),
      }),
    );
    assert.equal(ok.status, 200);
    assert.equal(((await ok.json()) as { products: unknown[] }).products.length, 1);
    assert.equal((await handler(new Request('https://shop.example/about'))).status, 404);
  });
});
