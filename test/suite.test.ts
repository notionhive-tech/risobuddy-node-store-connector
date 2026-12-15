import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { risobuddyMiddleware } from '../src/index.ts';
import { runContractSuite } from '../src/testing/index.ts';
import { shopAdapter } from '../example/shop-adapter.ts';
import { SECRET, startExampleShop } from './helpers.ts';

describe('contract test suite', () => {
  let shop: Awaited<ReturnType<typeof startExampleShop>>;
  before(async () => (shop = await startExampleShop()));
  after(() => shop.close());

  it('passes the example shop, with orders', async () => {
    const result = await runContractSuite({
      baseUrl: shop.baseUrl,
      secret: SECRET,
      createOrders: true,
    });
    const failed = result.results.filter((r) => r.status === 'failed');
    assert.deepEqual(failed, []);
    const skipped = result.results.filter((r) => r.status === 'skipped').map((r) => r.name);
    // The example lists every order feature.
    assert.deepEqual(skipped, ['features the store does not list answer unsupported_feature']);
    assert.ok(result.passed);
  });

  it('only reads unless asked to create orders', async () => {
    const result = await runContractSuite({
      baseUrl: `${shop.baseUrl}/risobuddy/v1/`,
      secret: SECRET,
    });
    assert.ok(result.passed);
    const orders = result.results.find((r) => r.name.startsWith('orders:'));
    assert.equal(orders?.status, 'skipped');
  });

  it('fails with a wrong secret, and stops when health fails', async () => {
    const result = await runContractSuite({ baseUrl: shop.baseUrl, secret: 'wrong' });
    assert.equal(result.passed, false);
    assert.equal(result.results.length, 1);
    assert.match(result.results[0]!.notes[0]!, /expected 200/);
  });

  it('reports an unreachable store', async () => {
    const result = await runContractSuite({ baseUrl: 'http://127.0.0.1:1', secret: SECRET });
    assert.equal(result.passed, false);
    assert.match(result.results[0]!.notes[0]!, /could not be reached/);
  });

  describe('finds the mistakes of a careless store', () => {
    // A store that skips the connector's safety nets: a hand-written handler around the
    // example data, with typical mistakes.
    let careless: { baseUrl: string; close: () => Promise<void> };
    before(async () => {
      const adapter = shopAdapter('http://127.0.0.1');
      const middleware = risobuddyMiddleware({ secret: SECRET, adapter, onError: () => {} });
      const t101 = (await adapter.getProduct('101'))!;
      const { stockQuantity: _hidden, ...variant } = t101.variants[0]!;
      const product101 = {
        ...t101,
        variants: [variant, ...t101.variants.slice(1).map(({ stockQuantity: _s, ...v }) => v)],
      };
      const server = createServer(async (req, res) => {
        // Changes the connector's answers to add the mistakes the connector itself prevents.
        const end = res.end.bind(res);
        res.end = ((chunk: unknown) => {
          const body = typeof chunk === 'string' ? chunk : chunk ? String(chunk) : '';
          if (!body.startsWith('{"products"')) return end(body);
          const list = JSON.parse(body);
          if (req.url?.includes('/similar')) {
            // Lists the product itself.
            list.products.unshift(product101);
          } else {
            // Ignores the limit, and returns the t-shirt whatever the filters.
            list.products = [...list.products, ...list.products, product101];
          }
          return end(JSON.stringify(list));
        }) as typeof res.end;
        await middleware(req, res);
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address() as AddressInfo;
      careless = {
        baseUrl: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise<void>((resolve) => {
            server.closeAllConnections();
            server.close(() => resolve());
          }),
      };
    });
    after(() => careless.close());

    it('reports each broken rule', async () => {
      const result = await runContractSuite({ baseUrl: careless.baseUrl, secret: SECRET });
      const failed = Object.fromEntries(
        result.results
          .filter((r) => r.status === 'failed')
          .map((r) => [r.name, r.notes.join(' | ')]),
      );
      assert.match(
        failed['search returns products in the contract format'] ?? '',
        /asked for 5 products, got 9/,
      );
      assert.match(
        failed['similar products'] ?? '',
        /include the product itself|asked for 2 similar products, got 3/,
      );
      assert.match(failed['search filters match the same variant'] ?? '', /product 101/);
      assert.equal(result.passed, false);
    });
  });
});
