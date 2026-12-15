import { createHash } from 'node:crypto';
import type { StoreAdapter } from './adapter.ts';
import {
  CONTRACT_VERSION,
  type CatalogInfo,
  type DeliveryOption,
  type OrderItem,
  type OrderRequest,
  type Product,
  type ProductList,
  type Quote,
  type SearchRequest,
  type StoreFeature,
  type StoreHealth,
} from './contract.ts';
import { sameMoney } from './decimal.ts';
import { ContractError } from './errors.ts';
import { productMatches } from './helpers.ts';
import { IDEMPOTENCY_TTL_S, MemoryIdempotencyStore, type IdempotencyStore } from './idempotency.ts';
import { buildQuote } from './quote.ts';
import { RateLimiter, type RateLimitOptions } from './rate-limit.ts';
import { check, isPlainObject, schemas, type Schema } from './schema.ts';
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, verify, type RawBody } from './signing.ts';
import { CONNECTOR_NAME, CONNECTOR_VERSION } from './version.ts';

export interface ConnectorOptions {
  // The secret from the RisoBuddy dashboard. During a rotation, pass both: [new, old].
  secret: string | readonly string[];
  adapter: StoreAdapter;
  // Require signed requests on the public routes too (`publicProducts: false` in health).
  requireSignature?: boolean;
  // Fill in `stockQuantity` (feature `stock_quantity`). Off by default: exact stock levels
  // are often private. When off, the connector removes them from every answer.
  stockQuantity?: boolean;
  // Shown in health, for RisoBuddy's support: { name: 'my-shop', version: '2.3.0' }.
  platform?: { name: string; version?: string };
  // false turns rate limiting off (for example when a proxy already limits).
  rateLimit?: RateLimitOptions | false;
  // Shared store of order answers; required when the store runs several processes.
  idempotencyStore?: IdempotencyStore;
  catalogCacheSeconds?: number;
  // Errors from the adapter and answers that break the contract. Default: console.error.
  onError?: (error: unknown, context: { route: string }) => void;
  // Current time in milliseconds; for tests.
  now?: () => number;
}

// A request as any HTTP framework can give it. `url` is the path with the query string; it may
// start with a prefix such as /api or /wp-json. Header names are lower case.
export interface ConnectorRequest {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  rawBody: RawBody;
  // For rate limiting.
  clientIp?: string;
}

export interface ConnectorResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface Connector {
  // The answer, or null when the request is not for the contract's routes.
  handle(request: ConnectorRequest): Promise<ConnectorResponse | null>;
  readonly features: StoreFeature[];
}

export const MAX_BODY_BYTES = 64 * 1024;
const BASE = '/risobuddy/v1';

type Route =
  | { name: 'health' | 'catalog' | 'search' }
  | { name: 'product' | 'similar'; id: string }
  | { name: 'delivery-options' | 'quote' | 'order' | 'order-status' };

interface Context {
  route: Route;
  query: URLSearchParams;
  body: unknown;
  headers: ConnectorRequest['headers'];
}

const PROTECTED = new Set(['delivery-options', 'quote', 'order', 'order-status']);

export function createConnector(options: ConnectorOptions): Connector {
  const secrets = (typeof options.secret === 'string' ? [options.secret] : [...options.secret])
    .map((s) => s.trim())
    .filter(Boolean);
  if (!secrets.length) throw new Error('RisoBuddy connector: a secret is required');
  const { adapter } = options;
  for (const method of ['catalog', 'searchProducts', 'getProduct'] as const) {
    if (typeof adapter[method] !== 'function') {
      throw new Error(`RisoBuddy connector: the adapter needs a ${method}() function`);
    }
  }

  const now = options.now ?? Date.now;
  const features = featuresOf(options);
  const limiter = options.rateLimit === false ? null : new RateLimiter(options.rateLimit, now);
  const idempotency = options.idempotencyStore ?? new MemoryIdempotencyStore(now);
  const inFlight = new Map<string, { bodyHash: string; work: Promise<ConnectorResponse> }>();
  const onError =
    options.onError ??
    ((error: unknown, context: { route: string }) =>
      console.error(`[risobuddy] ${context.route}:`, error));

  let catalogCache: { value: CatalogInfo; expires: number } | null = null;
  const catalog = async (): Promise<CatalogInfo> => {
    if (catalogCache && catalogCache.expires > now()) return catalogCache.value;
    const value = answer('catalog', schemas.catalog, await adapter.catalog());
    catalogCache = { value, expires: now() + (options.catalogCacheSeconds ?? 60) * 1000 };
    return value;
  };

  // Checks an adapter answer against the contract, so a mistake in the store's code shows up
  // as a clear error in its logs instead of a broken answer in the chat.
  function answer<T>(what: string, schema: Schema, value: T): T {
    const problems = check(value, schema, what);
    if (problems.length) {
      throw new AdapterMistake(
        `The adapter's ${what} does not match the contract: ${problems.slice(0, 5).join('; ')}`,
      );
    }
    return value;
  }

  const withoutStock = (product: Product): Product =>
    features.includes('stock_quantity')
      ? product
      : {
          ...product,
          variants: product.variants.map(({ stockQuantity: _hidden, ...variant }) => variant),
        };

  async function run(context: Context): Promise<{ status: number; body: unknown }> {
    const { route, body } = context;
    switch (route.name) {
      case 'health': {
        const health: StoreHealth = {
          contractVersion: CONTRACT_VERSION,
          connector: { name: CONNECTOR_NAME, version: CONNECTOR_VERSION },
          platform: options.platform ?? { name: 'node', version: process.versions.node },
          features,
          publicProducts: !options.requireSignature,
        };
        return { status: 200, body: health };
      }

      case 'catalog':
        return { status: 200, body: await catalog() };

      case 'search': {
        const request = body as SearchRequest;
        const price = request.filters?.price;
        if (price && price.currency !== (await catalog()).currency) {
          throw new ContractError('bad_request', `Prices are in ${(await catalog()).currency}`);
        }
        const limit = request.limit ?? 10;
        const list = answer<ProductList>(
          'search answer',
          schemas.productList,
          await adapter.searchProducts({ ...request, limit }),
        );
        const products = list.products
          .filter((p) => productMatches(p, request.filters))
          .slice(0, limit)
          .map(withoutStock);
        return { status: 200, body: { products, nextPage: list.nextPage } };
      }

      case 'product': {
        const product = await adapter.getProduct(route.id);
        if (!product) throw new ContractError('not_found', `No product ${route.id}`);
        return { status: 200, body: withoutStock(answer('product', schemas.product, product)) };
      }

      case 'similar': {
        const limit = Number(context.query.get('limit') ?? 6);
        if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
          throw new ContractError('bad_request', 'limit must be a whole number from 1 to 20');
        }
        const products = await adapter.similarProducts!(route.id, limit);
        if (!products) throw new ContractError('not_found', `No product ${route.id}`);
        const checked = answer('similar products', schemas.similarProducts, { products });
        return {
          status: 200,
          body: {
            products: checked.products
              .filter((p) => p.id !== route.id)
              .slice(0, limit)
              .map(withoutStock),
          },
        };
      }

      case 'delivery-options': {
        const { items } = body as { items: OrderItem[] };
        const options = await adapter.deliveryOptions!(items);
        return {
          status: 200,
          body: answer('delivery options', schemas.deliveryOptions, { options }),
        };
      }

      case 'quote': {
        const request = body as { items: OrderItem[]; deliveryOptionId: string };
        const quote = adapter.quote
          ? await adapter.quote(request)
          : (await buildQuote({ adapter, catalog: await catalog(), ...request })).quote;
        return { status: 200, body: answer('quote', schemas.quote, quote) };
      }

      case 'order':
        return placeOrder(context);

      case 'order-status': {
        const { orderNumber, phone } = body as { orderNumber: string; phone: string };
        const status = await adapter.orderStatus!(orderNumber, phone);
        // The same answer for "no such order" and "wrong phone", so numbers cannot be guessed.
        if (!status) throw new ContractError('not_found', 'No matching order');
        return { status: 200, body: answer('order status', schemas.orderStatus, status) };
      }
    }
  }

  async function placeOrder(context: Context): Promise<{ status: number; body: unknown }> {
    const request = context.body as OrderRequest;
    const { items, deliveryOptionId } = request;
    let quote: Quote;
    let deliveryOption: DeliveryOption | undefined;
    if (adapter.quote) {
      quote = await adapter.quote({ items, deliveryOptionId });
      deliveryOption = (await adapter.deliveryOptions!(items)).find(
        (o) => o.id === deliveryOptionId,
      );
      if (!deliveryOption) {
        throw new ContractError(
          'delivery_unavailable',
          `Delivery option ${deliveryOptionId} is not available`,
        );
      }
    } else {
      ({ quote, deliveryOption } = await buildQuote({
        adapter,
        catalog: await catalog(),
        items,
        deliveryOptionId,
      }));
    }
    answer('quote', schemas.quote, quote);
    // The customer confirmed a total; if prices or delivery changed since, they confirm again.
    if (!sameMoney(quote.total, request.expectedTotal)) {
      throw new ContractError('quote_changed', 'The total has changed', { quote });
    }
    const placed = await adapter.placeOrder!({
      items,
      deliveryOption,
      customer: request.customer,
      quote,
      paymentMethod: 'cod',
      idempotencyKey: header(context.headers, 'idempotency-key') ?? '',
    });
    const order = {
      orderNumber: String(placed.orderNumber),
      status: placed.status ?? 'pending',
      total: quote.total,
    };
    return { status: 201, body: answer('order', schemas.order, order) };
  }

  // Order requests go through here: the same key gets the same answer and creates nothing.
  async function idempotent(
    context: Context,
    rawBody: RawBody,
    route: string,
  ): Promise<ConnectorResponse> {
    const key = header(context.headers, 'idempotency-key');
    if (!key || key.length < 16 || key.length > 128) {
      return error(
        new ContractError('bad_request', 'Idempotency-Key must have 16 to 128 characters'),
      );
    }
    const bodyHash = createHash('sha256').update(rawBody).digest('hex');
    // A retry arriving while the first attempt is still running waits for its answer. The
    // attempt is registered before anything is awaited, so two requests cannot both start.
    const pending = inFlight.get(key);
    if (pending) return sameBodyOrConflict(await pending.work, pending.bodyHash, bodyHash);
    const work = (async () => {
      const stored = await idempotency.get(key);
      if (stored)
        return sameBodyOrConflict(json(stored.status, stored.body), stored.bodyHash, bodyHash);
      const response = await respond(context, route);
      // Only created orders are kept: after an error, a retry may succeed.
      if (response.status === 201) {
        await idempotency.set(
          key,
          { bodyHash, status: response.status, body: response.body },
          IDEMPOTENCY_TTL_S,
        );
      }
      return response;
    })();
    inFlight.set(key, { bodyHash, work });
    try {
      return await work;
    } finally {
      inFlight.delete(key);
    }
  }

  function sameBodyOrConflict(
    response: ConnectorResponse,
    storedHash: string | undefined,
    bodyHash: string,
  ): ConnectorResponse {
    if (storedHash && storedHash !== bodyHash) {
      return error(
        new ContractError(
          'idempotency_conflict',
          'This Idempotency-Key was used for a different order',
        ),
      );
    }
    return response;
  }

  async function respond(context: Context, route: string): Promise<ConnectorResponse> {
    try {
      const result = await run(context);
      return json(result.status, JSON.stringify(result.body));
    } catch (thrown) {
      if (thrown instanceof ContractError) return error(thrown);
      onError(thrown, { route });
      const message =
        thrown instanceof AdapterMistake ? thrown.message : 'The store failed to answer';
      return error(new ContractError('internal_error', message));
    }
  }

  async function handle(request: ConnectorRequest): Promise<ConnectorResponse | null> {
    const at = request.url.indexOf(`${BASE}/`);
    if (at === -1) return null;
    // The signed path starts at /risobuddy/, whatever prefix the store's framework adds.
    const path = request.url.slice(at);
    const [pathname = '', search = ''] = splitOnce(path, '?');
    const route = routeOf(request.method.toUpperCase(), pathname.slice(BASE.length));
    if (!route) return error(new ContractError('not_found', 'No such route'));

    const signatureGiven = header(request.headers, SIGNATURE_HEADER.toLowerCase()) !== undefined;
    const signed =
      signatureGiven &&
      verify({
        secrets,
        signature: header(request.headers, SIGNATURE_HEADER.toLowerCase()),
        timestamp: header(request.headers, TIMESTAMP_HEADER.toLowerCase()),
        method: request.method,
        path,
        rawBody: request.rawBody,
        now: Math.floor(now() / 1000),
      });

    const wait = limiter?.take(request.clientIp ?? 'unknown', signed) ?? 0;
    if (wait > 0) {
      const limited = error(new ContractError('rate_limited', 'Too many requests'));
      limited.headers['Retry-After'] = String(wait);
      return limited;
    }
    // A wrong signature is refused even on public routes: it is never treated as unsigned.
    if (signatureGiven && !signed) {
      return error(new ContractError('unauthorized', 'Invalid signature or timestamp'));
    }
    if (!signed && (PROTECTED.has(route.name) || options.requireSignature)) {
      return error(new ContractError('unauthorized', 'This route needs a signed request'));
    }

    const feature = FEATURE_OF[route.name];
    if (feature && !features.includes(feature)) {
      return error(
        new ContractError('unsupported_feature', `This store does not offer ${feature}`),
      );
    }

    let body: unknown;
    if (request.method.toUpperCase() === 'POST') {
      const parsed = parseBody(request.rawBody, BODY_SCHEMA[route.name]);
      if (parsed instanceof ContractError) return error(parsed);
      body = parsed;
    }
    const context: Context = {
      route,
      query: new URLSearchParams(search),
      body,
      headers: request.headers,
    };
    return route.name === 'order'
      ? idempotent(context, request.rawBody, route.name)
      : respond(context, route.name);
  }

  return { handle, features };
}

// An adapter answer that breaks the contract; its message names the fields.
class AdapterMistake extends Error {}

const FEATURE_OF: Partial<Record<Route['name'], StoreFeature>> = {
  similar: 'similar',
  'delivery-options': 'delivery_options',
  quote: 'cod_orders',
  order: 'cod_orders',
  'order-status': 'order_status',
};

const BODY_SCHEMA: Partial<Record<Route['name'], Schema>> = {
  search: schemas.searchRequest,
  'delivery-options': schemas.deliveryOptionsRequest,
  quote: schemas.quoteRequest,
  order: schemas.orderRequest,
  'order-status': schemas.orderStatusRequest,
};

function featuresOf(options: ConnectorOptions): StoreFeature[] {
  const { adapter } = options;
  const features: StoreFeature[] = ['search'];
  if (adapter.similarProducts) features.push('similar');
  if (adapter.deliveryOptions) features.push('delivery_options');
  if (adapter.deliveryOptions && adapter.placeOrder) features.push('cod_orders');
  if (adapter.orderStatus) features.push('order_status');
  if (options.stockQuantity) features.push('stock_quantity');
  return features;
}

function routeOf(method: string, path: string): Route | null {
  if (method === 'GET') {
    if (path === '/health') return { name: 'health' };
    if (path === '/catalog') return { name: 'catalog' };
    const product = /^\/products\/([^/]+)(\/similar)?$/.exec(path);
    if (product?.[1] && product[1] !== 'search') {
      let id: string;
      try {
        id = decodeURIComponent(product[1]);
      } catch {
        return null;
      }
      if (!id || id.length > 128) return null;
      return product[2] ? { name: 'similar', id } : { name: 'product', id };
    }
    return null;
  }
  if (method === 'POST') {
    switch (path) {
      case '/products/search':
        return { name: 'search' };
      case '/orders/delivery-options':
        return { name: 'delivery-options' };
      case '/orders/quote':
        return { name: 'quote' };
      case '/orders':
        return { name: 'order' };
      case '/orders/status':
        return { name: 'order-status' };
    }
  }
  return null;
}

function parseBody(raw: RawBody, schema: Schema | undefined): unknown {
  const size = typeof raw === 'string' ? Buffer.byteLength(raw) : raw.byteLength;
  if (size > MAX_BODY_BYTES)
    return new ContractError('bad_request', 'The request body is too large');
  let body: unknown;
  try {
    body = JSON.parse(typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8'));
  } catch {
    return new ContractError('bad_request', 'The request body is not JSON');
  }
  if (!isPlainObject(body))
    return new ContractError('bad_request', 'The request body must be an object');
  const problems = schema ? check(body, schema) : [];
  if (problems.length) return new ContractError('bad_request', problems.slice(0, 5).join('; '));
  return body;
}

function header(headers: ConnectorRequest['headers'], name: string): string | undefined {
  const value = headers[name];
  return Array.isArray(value) ? value[0] : value;
}

function splitOnce(text: string, separator: string): [string, string] {
  const at = text.indexOf(separator);
  return at === -1 ? [text, ''] : [text.slice(0, at), text.slice(at + 1)];
}

function json(status: number, body: string): ConnectorResponse {
  return {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    body,
  };
}

function error(thrown: ContractError): ConnectorResponse {
  return json(thrown.status, JSON.stringify(thrown.toBody()));
}
