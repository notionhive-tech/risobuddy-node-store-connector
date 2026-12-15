import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ContractError, createConnector, type StoreAdapter } from '../src/index.ts';
import { MemoryIdempotencyStore } from '../src/idempotency.ts';
import { orders } from '../example/shop-data.ts';
import { shopAdapter } from '../example/shop-adapter.ts';
import { exampleConnector, orderBody, SECRET } from './helpers.ts';

describe('connector', () => {
  describe('routes and signatures', () => {
    it('answers health with the features the adapter offers', async () => {
      const { request } = exampleConnector();
      const health = await request('GET', '/health');
      assert.equal(health.status, 200);
      assert.deepEqual(health.json.features, [
        'search',
        'similar',
        'delivery_options',
        'cod_orders',
        'order_status',
      ]);
      assert.equal(health.json.connector.name, '@risobuddy/store-connector');
      assert.equal(health.json.publicProducts, true);
    });

    it('works under any prefix, signing only from /risobuddy/', async () => {
      const { request } = exampleConnector();
      assert.equal((await request('GET', '/catalog', { prefix: '/api/shop' })).status, 200);
    });

    it('ignores other paths', async () => {
      const { connector } = exampleConnector();
      assert.equal(
        await connector.handle({ method: 'GET', url: '/products/101', headers: {}, rawBody: '' }),
        null,
      );
    });

    it('lets unsigned requests read products, unless the merchant requires signatures', async () => {
      assert.equal(
        (await exampleConnector().request('GET', '/products/101', { secret: null })).status,
        200,
      );
      const strict = exampleConnector({ requireSignature: true });
      assert.equal((await strict.request('GET', '/products/101', { secret: null })).status, 401);
      assert.equal((await strict.request('GET', '/health')).json.publicProducts, false);
    });

    it('refuses a wrong signature even on public routes', async () => {
      const response = await exampleConnector().request('GET', '/catalog', { secret: 'other' });
      assert.equal(response.status, 401);
      assert.equal(response.json.error.code, 'unauthorized');
    });

    it('requires a signature on order routes', async () => {
      const response = await exampleConnector().request('POST', '/orders/quote', {
        secret: null,
        body: {
          items: [{ productId: '101', variantId: '101-BLK-M', quantity: 1 }],
          deliveryOptionId: 'inside-dhaka',
        },
      });
      assert.equal(response.status, 401);
    });

    it('accepts the old secret during a rotation', async () => {
      const { request } = exampleConnector({ secret: ['new-secret', SECRET] });
      assert.equal((await request('GET', '/health')).status, 200);
    });

    it('answers unknown routes and wrong methods with not_found', async () => {
      const { request } = exampleConnector();
      assert.equal((await request('GET', '/nothing')).json.error.code, 'not_found');
      assert.equal((await request('GET', '/products/search')).json.error.code, 'not_found');
      assert.equal((await request('POST', '/catalog', { body: {} })).json.error.code, 'not_found');
    });

    it('answers unsupported_feature for routes the adapter does not offer', async () => {
      const {
        similarProducts: _s,
        orderStatus: _o,
        ...adapter
      } = shopAdapter('https://shop.example');
      const { request } = exampleConnector({ adapter });
      const similar = await request('GET', '/products/101/similar');
      assert.equal(similar.status, 404);
      assert.equal(similar.json.error.code, 'unsupported_feature');
      const status = await request('POST', '/orders/status', {
        body: { orderNumber: '1', phone: '+8801712345678' },
      });
      assert.equal(status.json.error.code, 'unsupported_feature');
    });

    it('limits requests per client, with a higher limit for signed ones', async () => {
      const { request } = exampleConnector({
        rateLimit: { unsignedPerMinute: 2, signedPerMinute: 3 },
      });
      for (let i = 0; i < 2; i++)
        assert.equal((await request('GET', '/catalog', { secret: null })).status, 200);
      const limited = await request('GET', '/catalog', { secret: null });
      assert.equal(limited.status, 429);
      assert.ok(Number(limited.headers['Retry-After']) > 0);
      assert.equal((await request('GET', '/catalog')).status, 200);
      assert.equal(
        (await request('GET', '/catalog', { secret: null, clientIp: '10.0.0.2' })).status,
        200,
      );
    });

    it('refuses a store without a secret or the required adapter functions', () => {
      assert.throws(
        () => createConnector({ secret: ' ', adapter: shopAdapter('https://x') }),
        /secret/,
      );
      assert.throws(
        () =>
          createConnector({
            secret: 's',
            adapter: { catalog: async () => ({}) } as unknown as StoreAdapter,
          }),
        /searchProducts/,
      );
    });
  });

  describe('products', () => {
    it('checks search requests', async () => {
      const { request } = exampleConnector();
      for (const body of [
        { query: 5 },
        { query: '', limit: 21 },
        { query: '', extra: true },
        { query: '', filters: { price: { max: '1' } } },
      ]) {
        const response = await request('POST', '/products/search', { body });
        assert.equal(response.status, 400, JSON.stringify(body));
        assert.equal(response.json.error.code, 'bad_request');
      }
      assert.equal((await request('POST', '/products/search', { raw: '{' })).status, 400);
      const otherCurrency = await request('POST', '/products/search', {
        body: { query: '', filters: { price: { max: '10.00', currency: 'USD' } } },
      });
      assert.equal(otherCurrency.status, 400);
    });

    it('matches attribute filters on the same variant', async () => {
      const { request } = exampleConnector();
      const search = (attributes: Record<string, string>) =>
        request('POST', '/products/search', { body: { query: '', filters: { attributes } } }).then(
          (r) => r.json.products.map((p: { id: string }) => p.id),
        );
      assert.deepEqual(await search({ color: 'black', size: 'L' }), ['101', '103']);
      // The t-shirt has black (M, L) and red XL, but no black XL.
      assert.deepEqual(await search({ color: 'black', size: 'XL' }), ['102', '103']);
    });

    it('includes subcategories, honours inStockOnly and leaves out unpublished products', async () => {
      const { request } = exampleConnector();
      const ids = (
        await request('POST', '/products/search', {
          body: { query: '', filters: { category: 'clothing', inStockOnly: true } },
        })
      ).json.products.map((p: { id: string }) => p.id);
      assert.deepEqual(ids, ['101', '102']);
    });

    it('drops products an adapter returns against the same-variant rule', async () => {
      const base = shopAdapter('https://shop.example');
      const careless: StoreAdapter = {
        ...base,
        searchProducts: (r) => base.searchProducts({ ...r, filters: {} }),
      };
      const { request } = exampleConnector({ adapter: careless });
      const response = await request('POST', '/products/search', {
        body: { query: '', filters: { attributes: { color: 'navy' } } },
      });
      assert.deepEqual(
        response.json.products.map((p: { id: string }) => p.id),
        ['102'],
      );
    });

    it('removes stock levels unless stock_quantity is turned on', async () => {
      const hidden = await exampleConnector().request('GET', '/products/101');
      assert.equal('stockQuantity' in hidden.json.variants[0], false);
      const shown = await exampleConnector({ stockQuantity: true }).request('GET', '/products/101');
      assert.equal(shown.json.variants[0].stockQuantity, 12);
    });

    it('answers not_found for unknown and unpublished products', async () => {
      const { request } = exampleConnector();
      assert.equal((await request('GET', '/products/999')).status, 404);
      assert.equal((await request('GET', '/products/105')).status, 404);
      assert.equal((await request('GET', '/products/999/similar')).status, 404);
    });

    it('turns an adapter answer that breaks the contract into internal_error, naming the field', async () => {
      const errors: unknown[] = [];
      const base = shopAdapter('https://shop.example');
      const broken: StoreAdapter = {
        ...base,
        getProduct: async (id) => {
          const product = await base.getProduct(id);
          return (
            product && { ...product, price: { ...product.price, amount: 450 as unknown as string } }
          );
        },
      };
      const { request } = exampleConnector({ adapter: broken, onError: (e) => errors.push(e) });
      const response = await request('GET', '/products/101');
      assert.equal(response.status, 500);
      assert.equal(response.json.error.code, 'internal_error');
      assert.match(response.json.error.message, /product\.price\.amount must be a string/);
      assert.equal(errors.length, 1);
    });

    it('keeps the messages of unexpected adapter errors out of the answer', async () => {
      const errors: unknown[] = [];
      const base = shopAdapter('https://shop.example');
      const failing: StoreAdapter = {
        ...base,
        getProduct: async () => {
          throw new Error('db password wrong');
        },
      };
      const response = await exampleConnector({
        adapter: failing,
        onError: (e) => errors.push(e),
      }).request('GET', '/products/101');
      assert.equal(response.status, 500);
      assert.doesNotMatch(response.body, /password/);
      assert.equal(errors.length, 1);
    });
  });

  describe('quotes and orders', () => {
    it('quotes with the store prices, labels and delivery fee', async () => {
      const response = await exampleConnector().request('POST', '/orders/quote', {
        body: {
          items: [
            { productId: '101', variantId: '101-BLK-M', quantity: 2 },
            { productId: '104', variantId: '104', quantity: 1 },
          ],
          deliveryOptionId: 'outside-dhaka',
        },
      });
      assert.equal(response.status, 200);
      assert.deepEqual(
        response.json.lines.map((l: { name: string }) => l.name),
        ['Classic Cotton T-Shirt (Black, M)', 'Ceramic Tea Mug'],
      );
      assert.deepEqual(response.json.subtotal, { amount: '1150.00', currency: 'BDT' });
      assert.deepEqual(response.json.total, { amount: '1270.00', currency: 'BDT' });
    });

    it('refuses what cannot be ordered', async () => {
      const { request } = exampleConnector();
      const quote = (items: unknown[], deliveryOptionId = 'inside-dhaka') =>
        request('POST', '/orders/quote', { body: { items, deliveryOptionId } });

      const soldOut = await quote([{ productId: '101', variantId: '101-WHT-L', quantity: 1 }]);
      assert.equal(soldOut.json.error.code, 'out_of_stock');
      assert.deepEqual(soldOut.json.error.items, [
        { productId: '101', variantId: '101-WHT-L', quantity: 1 },
      ]);
      assert.equal(
        (await quote([{ productId: '101', variantId: 'nope', quantity: 1 }])).json.error.code,
        'not_found',
      );
      assert.equal(
        (await quote([{ productId: '101', variantId: '101-BLK-M', quantity: 11 }])).json.error.code,
        'bad_request',
      );
      assert.equal(
        (await quote([{ productId: '101', variantId: '101-BLK-M', quantity: 1 }], 'moon')).json
          .error.code,
        'delivery_unavailable',
      );
      // Inside Dhaka has a 200.00 minimum; one mug is 250.00, so a cheaper order would fail. None
      // exists in the example, so check through a stricter minimum.
      const strict: StoreAdapter = {
        ...shopAdapter('https://shop.example'),
        deliveryOptions: async () => [
          {
            id: 'inside-dhaka',
            label: 'Inside Dhaka',
            fee: { amount: '60.00', currency: 'BDT' },
            minimumOrder: { amount: '1000.00', currency: 'BDT' },
          },
        ],
      };
      const below = await exampleConnector({ adapter: strict }).request('POST', '/orders/quote', {
        body: {
          items: [{ productId: '104', variantId: '104', quantity: 1 }],
          deliveryOptionId: 'inside-dhaka',
        },
      });
      assert.equal(below.json.error.code, 'below_minimum_order');
    });

    it('creates a pending order once per Idempotency-Key', async () => {
      const { request } = exampleConnector();
      const headers = { 'idempotency-key': 'rb-order-quote-0001' };
      const first = await request('POST', '/orders', { body: orderBody(), headers });
      assert.equal(first.status, 201);
      assert.deepEqual(first.json, {
        orderNumber: '10001',
        status: 'pending',
        total: { amount: '960.00', currency: 'BDT' },
      });
      const again = await request('POST', '/orders', { body: orderBody(), headers });
      assert.deepEqual(again.json, first.json);
      assert.equal(orders.size, 1);

      const conflict = await request('POST', '/orders', {
        body: orderBody({ deliveryOptionId: 'outside-dhaka' }),
        headers,
      });
      assert.equal(conflict.status, 409);
      assert.equal(conflict.json.error.code, 'idempotency_conflict');
    });

    it('creates one order when retries arrive at the same time', async () => {
      const { request } = exampleConnector();
      const headers = { 'idempotency-key': 'rb-order-quote-0002' };
      const answers = await Promise.all(
        [1, 2, 3].map(() => request('POST', '/orders', { body: orderBody(), headers })),
      );
      assert.deepEqual(new Set(answers.map((a) => a.json.orderNumber)), new Set(['10001']));
      assert.equal(orders.size, 1);
    });

    it('keeps answers in a shared store when given one', async () => {
      const shared = new MemoryIdempotencyStore();
      const headers = { 'idempotency-key': 'rb-order-quote-0003' };
      await exampleConnector({ idempotencyStore: shared }).request('POST', '/orders', {
        body: orderBody(),
        headers,
      });
      // Another process: a fresh connector, the same shared store.
      const other = createConnector({
        secret: SECRET,
        adapter: shopAdapter('https://shop.example'),
        idempotencyStore: shared,
      });
      assert.ok(await shared.get('rb-order-quote-0003'));
      assert.ok(other.features.includes('cod_orders'));
    });

    it('refuses an order without an Idempotency-Key, creating nothing', async () => {
      const response = await exampleConnector().request('POST', '/orders', { body: orderBody() });
      assert.equal(response.status, 400);
      assert.equal(orders.size, 0);
    });

    it('answers quote_changed with the new quote when the total differs', async () => {
      const response = await exampleConnector().request('POST', '/orders', {
        body: orderBody({ expectedTotal: { amount: '900.00', currency: 'BDT' } }),
        headers: { 'idempotency-key': 'rb-order-quote-0004' },
      });
      assert.equal(response.status, 409);
      assert.equal(response.json.error.code, 'quote_changed');
      assert.equal(response.json.error.quote.total.amount, '960.00');
      assert.equal(orders.size, 0);
    });

    it('does not remember failed orders, so a retry can succeed', async () => {
      let fail = true;
      const base = shopAdapter('https://shop.example');
      const flaky: StoreAdapter = {
        ...base,
        placeOrder: async (order) => {
          if (fail) throw new ContractError('out_of_stock', 'Gone', { items: order.items });
          return base.placeOrder!(order);
        },
      };
      const { request } = exampleConnector({ adapter: flaky });
      const headers = { 'idempotency-key': 'rb-order-quote-0005' };
      assert.equal((await request('POST', '/orders', { body: orderBody(), headers })).status, 409);
      fail = false;
      assert.equal((await request('POST', '/orders', { body: orderBody(), headers })).status, 201);
    });

    it('checks order details and payment method', async () => {
      const { request } = exampleConnector();
      const headers = { 'idempotency-key': 'rb-order-quote-0006' };
      for (const body of [
        orderBody({ paymentMethod: 'card' }),
        orderBody({
          customer: { name: 'A', phone: '01712345678', address: { line1: 'x', city: 'Dhaka' } },
        }),
      ]) {
        assert.equal((await request('POST', '/orders', { body, headers })).status, 400);
      }
    });

    it('answers order status only for the matching phone', async () => {
      const { request } = exampleConnector();
      await request('POST', '/orders', {
        body: orderBody(),
        headers: { 'idempotency-key': 'rb-order-quote-0007' },
      });
      const status = (phone: string) =>
        request('POST', '/orders/status', { body: { orderNumber: '10001', phone } });
      const found = await status('+8801712345678');
      assert.equal(found.status, 200);
      assert.equal(found.json.status, 'pending');
      assert.equal((await status('+8801799999999')).status, 404);
      assert.equal(
        (
          await request('POST', '/orders/status', {
            body: { orderNumber: '999', phone: '+8801712345678' },
          })
        ).status,
        404,
      );
    });
  });
});
