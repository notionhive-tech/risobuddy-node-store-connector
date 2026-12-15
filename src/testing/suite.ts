import { randomUUID } from 'node:crypto';
import type {
  CatalogInfo,
  DeliveryOption,
  Order,
  OrderItem,
  Product,
  Quote,
  StoreHealth,
  Variant,
} from '../contract.ts';
import { addMoney, compareDecimal, multiplyMoney, sameMoney } from '../decimal.ts';
import { variantMatches } from '../helpers.ts';
import { check, schemas, type Schema } from '../schema.ts';
import { sign } from '../signing.ts';

// The contract test suite: checks over HTTP that a store answers the RisoBuddy store contract.
// It works with any store, whatever its language: the Node, Laravel and WooCommerce
// connectors and stores that implement the contract themselves.
//
// It only reads, unless `createOrders` is set: then it places test orders (and asks the store
// to refuse others), so run that only against a test store.

export interface SuiteOptions {
  // Where the contract's routes start, without /risobuddy/v1: https://shop.example/wp-json
  baseUrl: string;
  secret: string;
  // Places real (test) orders to check ordering and idempotency.
  createOrders?: boolean;
  // Phone number for test orders (E.164).
  phone?: string;
  // Called after each check, for live output.
  onResult?: (result: CheckResult) => void;
  // For tests: the fetch to use and the current time in milliseconds.
  fetch?: typeof fetch;
  now?: () => number;
}

export interface CheckResult {
  name: string;
  status: 'passed' | 'failed' | 'skipped';
  // What is wrong, or why the check was skipped.
  notes: string[];
}

export interface SuiteResult {
  passed: boolean;
  results: CheckResult[];
}

interface Reply {
  status: number;
  json: unknown;
  text: string;
  retryAfter: string | null;
}

type Signing = 'signed' | 'unsigned' | 'wrong-secret' | 'old-timestamp' | 'other-body';

class Skip extends Error {}
class Failed extends Error {
  readonly notes: string[];
  constructor(notes: string[]) {
    super(notes.join('; '));
    this.notes = notes;
  }
}

const BASE = '/risobuddy/v1';

export async function runContractSuite(options: SuiteOptions): Promise<SuiteResult> {
  const baseUrl = options.baseUrl.replace(/\/+$/, '').replace(/\/risobuddy\/v1$/, '');
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const phone = options.phone ?? '+8801700000000';
  const results: CheckResult[] = [];

  // What earlier checks learned, for later ones.
  const state: {
    health?: StoreHealth;
    catalog?: CatalogInfo;
    products: Product[];
    deliveryOptions?: DeliveryOption[];
    item?: OrderItem;
    quote?: Quote;
    order?: Order;
  } = { products: [] };

  async function call(
    method: 'GET' | 'POST',
    path: string,
    init: {
      body?: unknown;
      rawBody?: string;
      signing?: Signing;
      headers?: Record<string, string>;
    } = {},
  ): Promise<Reply> {
    const rawBody = init.rawBody ?? (init.body === undefined ? '' : JSON.stringify(init.body));
    const signing = init.signing ?? 'signed';
    const headers: Record<string, string> = { Accept: 'application/json', ...init.headers };
    if (method === 'POST') headers['Content-Type'] = 'application/json';
    if (signing !== 'unsigned') {
      const timestamp = Math.floor(now() / 1000) - (signing === 'old-timestamp' ? 400 : 0);
      const secret = signing === 'wrong-secret' ? `${options.secret}-wrong` : options.secret;
      const signedBody = signing === 'other-body' ? `${rawBody} ` : rawBody;
      headers['X-RisoBuddy-Timestamp'] = String(timestamp);
      headers['X-RisoBuddy-Signature'] = sign(secret, timestamp, method, BASE + path, signedBody);
    }
    let response: Response;
    try {
      response = await doFetch(baseUrl + BASE + path, {
        method,
        headers,
        body: method === 'POST' ? rawBody : undefined,
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      throw new Failed([
        `${method} ${BASE}${path} could not be reached: ${(error as Error).message}`,
      ]);
    }
    const text = await response.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    return { status: response.status, json, text, retryAfter: response.headers.get('retry-after') };
  }

  // Expectations. Each throws Failed with what was wrong.
  const where = (reply: Reply) => `(answer: ${reply.status} ${reply.text.slice(0, 200)})`;
  function expectStatus(reply: Reply, status: number, what: string): void {
    if (reply.status !== status) throw new Failed([`${what}: expected ${status} ${where(reply)}`]);
  }
  function expectShape<T>(value: unknown, schema: Schema, what: string): T {
    const problems = check(value, schema, what);
    if (problems.length) throw new Failed(problems.slice(0, 10));
    return value as T;
  }
  function expectError(reply: Reply, status: number, code: string, what: string): void {
    if (reply.status === 429)
      throw new Failed([`${what}: rate limited; run the suite again in a minute`]);
    const problems =
      reply.json === undefined
        ? ['the body is not JSON']
        : check(reply.json, schemas.error, 'error body');
    const actual = (reply.json as { error?: { code?: string } } | undefined)?.error?.code;
    if (reply.status !== status || actual !== code || problems.length) {
      throw new Failed([
        `${what}: expected ${status} with error code ${code} ${where(reply)}`,
        ...problems.slice(0, 3),
      ]);
    }
  }
  function expectTrue(ok: boolean, note: string): void {
    if (!ok) throw new Failed([note]);
  }
  const has = (feature: string) => state.health?.features.includes(feature as never) ?? false;
  const needs = (feature: string) => {
    if (!has(feature)) throw new Skip(`the store does not list the ${feature} feature`);
  };

  async function test(name: string, body: () => Promise<void>): Promise<void> {
    let result: CheckResult;
    try {
      await body();
      result = { name, status: 'passed', notes: [] };
    } catch (error) {
      if (error instanceof Skip) result = { name, status: 'skipped', notes: [error.message] };
      else if (error instanceof Failed) result = { name, status: 'failed', notes: error.notes };
      else result = { name, status: 'failed', notes: [String((error as Error)?.message ?? error)] };
    }
    results.push(result);
    options.onResult?.(result);
  }

  // Health first: without it nothing else can be checked.
  await test('health answers with the contract format', async () => {
    const reply = await call('GET', '/health');
    expectStatus(reply, 200, 'signed GET /health');
    state.health = expectShape<StoreHealth>(reply.json, schemas.health, 'health');
    expectTrue(state.health.features.includes('search'), 'health.features must include search');
  });
  if (!state.health) return finish();

  await test('refuses a signature made with another secret', async () => {
    expectError(
      await call('GET', '/health', { signing: 'wrong-secret' }),
      401,
      'unauthorized',
      'wrong secret',
    );
  });
  await test('refuses a timestamp more than 300 seconds old', async () => {
    expectError(
      await call('GET', '/catalog', { signing: 'old-timestamp' }),
      401,
      'unauthorized',
      'old timestamp',
    );
  });
  await test('refuses a body that differs from the signed one', async () => {
    const reply = await call('POST', '/products/search', {
      body: { query: '' },
      signing: 'other-body',
    });
    expectError(reply, 401, 'unauthorized', 'changed body');
  });
  await test('public routes follow publicProducts', async () => {
    const reply = await call('GET', '/catalog', { signing: 'unsigned' });
    if (state.health!.publicProducts)
      expectStatus(reply, 200, 'unsigned GET /catalog with publicProducts true');
    else expectError(reply, 401, 'unauthorized', 'unsigned GET /catalog with publicProducts false');
  });
  await test('order routes need a signature', async () => {
    const route = has('cod_orders')
      ? '/orders/quote'
      : has('order_status')
        ? '/orders/status'
        : has('delivery_options')
          ? '/orders/delivery-options'
          : null;
    if (!route) throw new Skip('the store lists no order features');
    const reply = await call('POST', route, {
      body: {
        items: [{ productId: '1', variantId: '1', quantity: 1 }],
        deliveryOptionId: 'x',
        orderNumber: '1',
        phone,
      },
      signing: 'unsigned',
    });
    expectError(reply, 401, 'unauthorized', `unsigned POST ${route}`);
  });

  await test('catalog answers with the contract format', async () => {
    const reply = await call('GET', '/catalog');
    expectStatus(reply, 200, 'GET /catalog');
    const catalog = expectShape<CatalogInfo>(reply.json, schemas.catalog, 'catalog');
    const codes = catalog.categories.map((c) => c.code);
    expectTrue(new Set(codes).size === codes.length, 'catalog.categories has repeated codes');
    for (const category of catalog.categories) {
      if (category.parentCode)
        expectTrue(
          codes.includes(category.parentCode),
          `category ${category.code} has an unknown parentCode`,
        );
    }
    for (const pattern of catalog.productUrlPatterns)
      expectTrue(pattern.startsWith('/'), `product URL pattern ${pattern} must start with /`);
    state.catalog = catalog;
  });

  await test('search returns products in the contract format', async () => {
    const reply = await call('POST', '/products/search', { body: { query: '', limit: 5 } });
    expectStatus(reply, 200, 'POST /products/search with an empty query');
    const list = expectShape<{ products: Product[]; nextPage: string | null }>(
      reply.json,
      schemas.productList,
      'search',
    );
    // Kept even if a rule below fails, so the later checks still run.
    state.products = list.products.slice(0, 5);
    expectTrue(
      list.products.length > 0,
      'an empty query returned no products; the suite needs at least one published product',
    );
    expectTrue(list.products.length <= 5, `asked for 5 products, got ${list.products.length}`);
    for (const product of list.products) checkProduct(product);

    if (list.nextPage) {
      const next = await call('POST', '/products/search', {
        body: { query: '', limit: 5, page: list.nextPage },
      });
      expectStatus(next, 200, 'the next page');
      const page = expectShape<{ products: Product[] }>(
        next.json,
        schemas.productList,
        'next page',
      );
      const repeated = page.products.filter((p) => list.products.some((q) => q.id === p.id));
      expectTrue(
        !repeated.length,
        `the next page repeats products ${repeated.map((p) => p.id).join(', ')}`,
      );
    }
  });

  // Products' own rules, beyond their format.
  function checkProduct(product: Product): void {
    const notes: string[] = [];
    const currency = state.catalog?.currency;
    const variantIds = product.variants.map((v) => v.id);
    if (new Set(variantIds).size !== variantIds.length)
      notes.push(`product ${product.id} repeats variant ids`);
    const lowest = product.variants.reduce((low, v) =>
      compareDecimal(v.price.amount, low.price.amount) < 0 ? v : low,
    );
    if (compareDecimal(product.price.amount, lowest.price.amount) !== 0)
      notes.push(
        `product ${product.id}: price ${product.price.amount} is not the lowest variant price ${lowest.price.amount}`,
      );
    if (product.inStock !== product.variants.some((v) => v.inStock))
      notes.push(`product ${product.id}: inStock must be true exactly when a variant is in stock`);
    for (const v of [product, ...product.variants]) {
      if (currency && v.price.currency !== currency)
        notes.push(
          `product ${product.id}: price in ${v.price.currency}, the catalogue uses ${currency}`,
        );
      if (v.price.regular && compareDecimal(v.price.regular, v.price.amount) <= 0)
        notes.push(
          `product ${product.id}: price.regular must be higher than price.amount (a sale)`,
        );
    }
    for (const v of product.variants) {
      if (v.minQuantity > v.maxQuantity)
        notes.push(`variant ${v.id}: minQuantity is above maxQuantity`);
      if (v.stockQuantity !== undefined && !has('stock_quantity'))
        notes.push(`variant ${v.id}: stockQuantity is sent without the stock_quantity feature`);
    }
    if (/<[a-z][^>]*>/i.test(product.description))
      notes.push(`product ${product.id}: description contains HTML`);
    if (notes.length) throw new Failed(notes);
  }

  await test('search filters match the same variant', async () => {
    const product = state.products.find((p) =>
      p.variants.some((v) => Object.keys(v.attributes).length),
    );
    if (!product) throw new Skip('no product with variant attributes among the first results');
    const variant = product.variants.find((v) => Object.keys(v.attributes).length) as Variant;
    const filters = {
      ...(product.category && { category: product.category }),
      attributes: variant.attributes,
      price: { max: variant.price.amount, currency: variant.price.currency },
    };
    const reply = await call('POST', '/products/search', {
      body: { query: '', filters, limit: 20 },
    });
    expectStatus(reply, 200, 'search with filters');
    const list = expectShape<{ products: Product[] }>(
      reply.json,
      schemas.productList,
      'filtered search',
    );
    expectTrue(
      list.products.length > 0,
      `filters ${JSON.stringify(filters)} found nothing, though product ${product.id} matches`,
    );
    for (const found of list.products) {
      expectTrue(
        found.variants.some((v) => variantMatches(v, filters)),
        `product ${found.id} has no single variant matching ${JSON.stringify(filters.attributes)} at most ${filters.price.max}`,
      );
    }

    const inStock = await call('POST', '/products/search', {
      body: { query: '', filters: { inStockOnly: true }, limit: 20 },
    });
    expectStatus(inStock, 200, 'search with inStockOnly');
    for (const found of expectShape<{ products: Product[] }>(
      inStock.json,
      schemas.productList,
      'in-stock search',
    ).products) {
      expectTrue(
        found.variants.some((v) => v.inStock),
        `product ${found.id} is out of stock but inStockOnly was asked`,
      );
    }

    // A combination that exists only across two variants must not match.
    const mixed = mixedCombination(state.products);
    if (mixed) {
      const reply2 = await call('POST', '/products/search', {
        body: { query: '', filters: { attributes: mixed.attributes }, limit: 20 },
      });
      expectStatus(reply2, 200, 'search with a mixed combination');
      const found = expectShape<{ products: Product[] }>(
        reply2.json,
        schemas.productList,
        'mixed search',
      ).products;
      expectTrue(
        !found.some((p) => p.id === mixed.productId),
        `product ${mixed.productId} was returned for ${JSON.stringify(mixed.attributes)}, which none of its variants has`,
      );
    }
  });

  await test('refuses a price filter in another currency', async () => {
    const other = state.catalog?.currency === 'XTS' ? 'XXX' : 'XTS';
    const reply = await call('POST', '/products/search', {
      body: { query: '', filters: { price: { max: '10.00', currency: other } } },
    });
    expectError(reply, 400, 'bad_request', `price filter in ${other}`);
  });
  await test('refuses an invalid search', async () => {
    expectError(
      await call('POST', '/products/search', { body: { query: 5 } }),
      400,
      'bad_request',
      'query as a number',
    );
    expectError(
      await call('POST', '/products/search', { rawBody: '{not json' }),
      400,
      'bad_request',
      'a body that is not JSON',
    );
    expectError(
      await call('POST', '/products/search', { body: { query: '', limit: 50 } }),
      400,
      'bad_request',
      'limit 50',
    );
  });

  await test('product details', async () => {
    const first = state.products[0];
    if (!first) throw new Skip('no product found by search');
    const reply = await call('GET', `/products/${encodeURIComponent(first.id)}`);
    expectStatus(reply, 200, `GET /products/${first.id}`);
    const product = expectShape<Product>(reply.json, schemas.product, 'product');
    expectTrue(product.id === first.id, `asked for product ${first.id}, got ${product.id}`);
    checkProduct(product);
    const missing = await call('GET', `/products/risobuddy-suite-${randomUUID()}`);
    expectError(missing, 404, 'not_found', 'an unknown product');
  });

  await test('similar products', async () => {
    const first = state.products[0];
    if (!has('similar')) {
      if (!first) throw new Skip('no product found by search');
      expectError(
        await call('GET', `/products/${encodeURIComponent(first.id)}/similar`),
        404,
        'unsupported_feature',
        'similar without the feature',
      );
      return;
    }
    if (!first) throw new Skip('no product found by search');
    const reply = await call('GET', `/products/${encodeURIComponent(first.id)}/similar?limit=2`);
    expectStatus(reply, 200, 'similar products');
    const list = expectShape<{ products: Product[] }>(
      reply.json,
      schemas.similarProducts,
      'similar',
    );
    expectTrue(
      list.products.length <= 2,
      `asked for 2 similar products, got ${list.products.length}`,
    );
    expectTrue(
      !list.products.some((p) => p.id === first.id),
      'similar products include the product itself',
    );
    expectError(
      await call('GET', `/products/risobuddy-suite-${randomUUID()}/similar`),
      404,
      'not_found',
      'similar of an unknown product',
    );
  });

  await test('features the store does not list answer unsupported_feature', async () => {
    const routes: Array<[string, string, unknown]> = [
      [
        'delivery_options',
        '/orders/delivery-options',
        { items: [{ productId: '1', variantId: '1', quantity: 1 }] },
      ],
      [
        'cod_orders',
        '/orders/quote',
        { items: [{ productId: '1', variantId: '1', quantity: 1 }], deliveryOptionId: 'x' },
      ],
      ['order_status', '/orders/status', { orderNumber: '1', phone }],
    ];
    const unlisted = routes.filter(([feature]) => !has(feature));
    if (!unlisted.length) throw new Skip('the store lists every order feature');
    for (const [feature, path, body] of unlisted) {
      expectError(
        await call('POST', path, { body }),
        404,
        'unsupported_feature',
        `${path} without ${feature}`,
      );
    }
  });

  await test('delivery options', async () => {
    needs('delivery_options');
    state.item = orderableItem(state.products);
    if (!state.item) throw new Skip('no in-stock variant among the first results');
    const reply = await call('POST', '/orders/delivery-options', { body: { items: [state.item] } });
    expectStatus(reply, 200, 'delivery options');
    const { options: list } = expectShape<{ options: DeliveryOption[] }>(
      reply.json,
      schemas.deliveryOptions,
      'delivery options',
    );
    expectTrue(list.length > 0, 'no delivery option for an in-stock item');
    for (const option of list) {
      expectTrue(
        option.fee.currency === state.catalog?.currency,
        `delivery option ${option.id} has a fee in another currency`,
      );
      if (option.estimatedDays)
        expectTrue(
          option.estimatedDays.min <= option.estimatedDays.max,
          `delivery option ${option.id}: estimatedDays.min is above max`,
        );
    }
    state.deliveryOptions = list;
  });

  await test('quote adds up', async () => {
    needs('cod_orders');
    const option = cheapestUsable();
    const item = state.item as OrderItem;
    const reply = await call('POST', '/orders/quote', {
      body: { items: [item], deliveryOptionId: option.id },
    });
    if (reply.status === 409)
      throw new Skip(
        `the quote was refused (${reply.text.slice(0, 120)}); add a product that can be ordered alone`,
      );
    expectStatus(reply, 200, 'quote');
    const quote = expectShape<Quote>(reply.json, schemas.quote, 'quote');
    checkQuote(quote, [item], option);
    state.quote = quote;
  });

  await test('quote refusals', async () => {
    needs('cod_orders');
    const option = cheapestUsable();
    const item = state.item as OrderItem;
    expectError(
      await call('POST', '/orders/quote', {
        body: { items: [item], deliveryOptionId: `risobuddy-suite-${randomUUID()}` },
      }),
      409,
      'delivery_unavailable',
      'an unknown delivery option',
    );
    expectError(
      await call('POST', '/orders/quote', {
        body: {
          items: [{ ...item, variantId: `risobuddy-suite-${randomUUID()}` }],
          deliveryOptionId: option.id,
        },
      }),
      404,
      'not_found',
      'an unknown variant',
    );
    const soldOut = state.products.flatMap((p) =>
      p.variants
        .filter((v) => !v.inStock)
        .map((v) => ({ productId: p.id, variantId: v.id, quantity: v.minQuantity })),
    )[0];
    if (soldOut) {
      const reply = await call('POST', '/orders/quote', {
        body: { items: [soldOut], deliveryOptionId: option.id },
      });
      expectError(reply, 409, 'out_of_stock', 'an out-of-stock variant');
      const items = (reply.json as { error: { items?: OrderItem[] } }).error.items ?? [];
      expectTrue(
        items.some((i) => i.variantId === soldOut.variantId),
        'out_of_stock must list the unavailable items',
      );
    }
  });

  function cheapestUsable(): DeliveryOption {
    if (!state.item) throw new Skip('no in-stock variant among the first results');
    const option = state.deliveryOptions?.[0];
    if (!option)
      throw new Skip('no delivery options (feature delivery_options is needed to quote)');
    return option;
  }

  function checkQuote(quote: Quote, items: OrderItem[], option: DeliveryOption): void {
    const currency = state.catalog!.currency;
    expectTrue(
      quote.lines.length === items.length,
      `the quote has ${quote.lines.length} lines for ${items.length} items`,
    );
    for (const [i, line] of quote.lines.entries()) {
      const item = items[i]!;
      expectTrue(
        line.productId === item.productId &&
          line.variantId === item.variantId &&
          line.quantity === item.quantity,
        `quote line ${i} does not match the item asked for`,
      );
      expectTrue(
        sameMoney(line.lineTotal, multiplyMoney(line.unitPrice, line.quantity)),
        `quote line ${i}: lineTotal is not unitPrice × quantity`,
      );
    }
    expectTrue(
      sameMoney(quote.subtotal, addMoney(currency, ...quote.lines.map((l) => l.lineTotal))),
      'quote.subtotal is not the sum of the lines',
    );
    expectTrue(
      sameMoney(quote.deliveryFee, option.fee),
      'quote.deliveryFee differs from the delivery option fee',
    );
    expectTrue(
      sameMoney(quote.total, addMoney(currency, quote.subtotal, quote.deliveryFee)),
      'quote.total is not subtotal + deliveryFee',
    );
  }

  await test('orders: Idempotency-Key, changed totals and repeats', async () => {
    needs('cod_orders');
    if (!options.createOrders)
      throw new Skip('places test orders; run with --create-orders against a test store');
    if (!state.quote || !state.item) throw new Skip('the quote check did not pass');
    const option = cheapestUsable();
    const body = {
      items: [state.item],
      deliveryOptionId: option.id,
      customer: {
        name: 'RisoBuddy contract test',
        phone,
        address: { line1: 'Test order, please cancel', city: 'Dhaka' },
        note: 'Created by the RisoBuddy contract test suite. Please cancel.',
      },
      expectedTotal: state.quote.total,
      paymentMethod: 'cod',
    };

    expectError(
      await call('POST', '/orders', { body }),
      400,
      'bad_request',
      'an order without Idempotency-Key',
    );

    const wrongTotal = { ...body, expectedTotal: { ...state.quote.total, amount: '0.01' } };
    const changed = await call('POST', '/orders', {
      body: wrongTotal,
      headers: { 'Idempotency-Key': `rb-suite-${randomUUID()}` },
    });
    expectError(changed, 409, 'quote_changed', 'an order with a different total');
    expectShape(
      (changed.json as { error: { quote?: unknown } }).error.quote,
      schemas.quote,
      'quote_changed error.quote',
    );

    const key = `rb-suite-${randomUUID()}`;
    const first = await call('POST', '/orders', { body, headers: { 'Idempotency-Key': key } });
    expectStatus(first, 201, 'an order');
    const order = expectShape<Order>(first.json, schemas.order, 'order');
    expectTrue(order.status === 'pending', `a new order must be pending, not ${order.status}`);
    expectTrue(
      sameMoney(order.total, state.quote.total),
      'order.total differs from the quote total',
    );
    state.order = order;

    const again = await call('POST', '/orders', { body, headers: { 'Idempotency-Key': key } });
    expectStatus(again, 201, 'the same order sent again');
    const repeat = expectShape<Order>(again.json, schemas.order, 'repeated order');
    expectTrue(
      repeat.orderNumber === order.orderNumber,
      `the repeated request created order ${repeat.orderNumber} besides ${order.orderNumber}`,
    );

    const other = { ...body, customer: { ...body.customer, name: 'RisoBuddy contract test 2' } };
    expectError(
      await call('POST', '/orders', { body: other, headers: { 'Idempotency-Key': key } }),
      409,
      'idempotency_conflict',
      'the same key with another body',
    );
  });

  await test('order status', async () => {
    needs('order_status');
    expectError(
      await call('POST', '/orders/status', {
        body: { orderNumber: `rb-suite-${randomUUID()}`.slice(0, 40), phone },
      }),
      404,
      'not_found',
      'an unknown order',
    );
    if (!state.order)
      throw new Skip('checked unknown orders only; known orders need --create-orders');
    const reply = await call('POST', '/orders/status', {
      body: { orderNumber: state.order.orderNumber, phone },
    });
    expectStatus(reply, 200, 'status of the test order');
    const status = expectShape<{ orderNumber: string }>(
      reply.json,
      schemas.orderStatus,
      'order status',
    );
    expectTrue(status.orderNumber === state.order.orderNumber, 'the status is for another order');
    expectError(
      await call('POST', '/orders/status', {
        body: { orderNumber: state.order.orderNumber, phone: '+15555550100' },
      }),
      404,
      'not_found',
      'the test order with another phone',
    );
  });

  await test('unknown routes answer 404 with the contract error format', async () => {
    expectError(
      await call('GET', `/risobuddy-suite-${randomUUID()}`),
      404,
      'not_found',
      'an unknown route',
    );
  });

  return finish();

  function finish(): SuiteResult {
    return { passed: results.every((r) => r.status !== 'failed'), results };
  }
}

// The first in-stock variant, at its smallest order quantity.
function orderableItem(products: Product[]): OrderItem | undefined {
  for (const product of products) {
    const variant = product.variants.find((v) => v.inStock);
    if (variant)
      return { productId: product.id, variantId: variant.id, quantity: variant.minQuantity };
  }
  return undefined;
}

// Attribute values taken from two variants of one product that no single variant has, such as
// black (from a black L) with XL (from a red XL) when there is no black XL.
function mixedCombination(
  products: Product[],
): { productId: string; attributes: Record<string, string> } | null {
  for (const product of products) {
    for (const a of product.variants) {
      for (const b of product.variants) {
        for (const [codeA, valueA] of Object.entries(a.attributes)) {
          for (const [codeB, valueB] of Object.entries(b.attributes)) {
            if (codeA === codeB) continue;
            const attributes = { [codeA]: valueA, [codeB]: valueB };
            if (!product.variants.some((v) => variantMatches(v, { attributes }))) {
              return { productId: product.id, attributes };
            }
          }
        }
      }
    }
  }
  return null;
}
