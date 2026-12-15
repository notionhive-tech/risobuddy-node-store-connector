# @risobuddy/store-connector

Connects a Node.js store to the RisoBuddy chatbot. The connector adds the RisoBuddy store contract's routes (`/risobuddy/v1/...`) to your application, so the chatbot can search your products, show prices and stock, and take cash-on-delivery orders.

You write one small **adapter** that reads your own database. The connector does the rest: routes, signature checks, request validation, rate limits, quotes, order idempotency and the answer formats. Your existing routes and login do not change.

Requires Node.js 20 or later. No runtime dependencies.

## Install

```sh
npm install @risobuddy/store-connector
```

### Before the package is on npm

Build a tarball from this folder and install it in your store:

```sh
# in connectors/node
npm install
npm pack                 # builds and writes risobuddy-store-connector-0.1.0.tgz

# in your store's project
npm install /path/to/risobuddy-store-connector-0.1.0.tgz
```

Or, once the connector has its own git repository, install it from there (the package is built on install):

```sh
npm install git+https://github.com/notionhive-tech/risobuddy-node-store-connector.git#v0.1.0
```

Commit the `.tgz` to your store's repository, or keep it where your deploy can reach it, so production installs the same file.

## Set up

1. In the RisoBuddy dashboard, open **Store**, choose **Node**, enter your store's address and press **Connect**. Copy the secret shown; it is shown once.
2. Put it in your environment as `RISOBUDDY_SECRET`.
3. Write an adapter and mount the connector (below).
4. Press **Test connection** in the dashboard, and run the contract test suite.

### Express (or any Node HTTP server)

```js
import express from 'express';
import { risobuddyMiddleware } from '@risobuddy/store-connector';
import { adapter } from './risobuddy-adapter.js';

const app = express();

// Before express.json(): the signature covers the raw request body.
app.use(risobuddyMiddleware({ secret: process.env.RISOBUDDY_SECRET, adapter }));
app.use(express.json());
```

If a body parser must run first, keep the raw body for the connector:

```js
app.use(express.json({ verify: (req, _res, buffer) => (req.rawBody = buffer) }));
```

The middleware also works with a plain `http.createServer` handler: `middleware(req, res, next)`.

### Fetch API frameworks (Hono, Next.js, Bun, Deno)

```js
import { risobuddyFetchHandler } from '@risobuddy/store-connector';

const risobuddy = risobuddyFetchHandler({ secret: process.env.RISOBUDDY_SECRET, adapter });

// Next.js: app/risobuddy/v1/[...path]/route.js
export const GET = risobuddy;
export const POST = risobuddy;
```

### Other frameworks

`createConnector(options).handle({ method, url, headers, rawBody, clientIp })` returns `{ status, headers, body }`, or `null` when the path is not a RisoBuddy route.

## The adapter

```ts
import type { StoreAdapter } from '@risobuddy/store-connector';

export const adapter: StoreAdapter = {
  async catalog() { /* currency, categories, filterable attributes, product page patterns */ },
  async searchProducts(request) { /* products matching the words and filters, request.limit at most */ },
  async getProduct(id) { /* one published product, or null */ },

  // Optional: each one turns on a feature.
  async similarProducts(id, limit) { /* related products, or null for an unknown id */ },
  async deliveryOptions(items) { /* delivery areas with fees and minimum orders */ },
  async placeOrder(order) { /* create a PENDING order; return { orderNumber } */ },
  async orderStatus(orderNumber, phone) { /* status, or null when the number or phone does not match */ },
};
```

| Adapter functions | Feature RisoBuddy uses |
| ----------------- | ---------------------- |
| `catalog`, `searchProducts`, `getProduct` (required) | Product search, cards and details |
| `similarProducts` | "Similar products" |
| `deliveryOptions` | Delivery areas in the order form |
| `deliveryOptions` and `placeOrder` | Cash-on-delivery orders |
| `orderStatus` | "Check an order" |

The full example is in [`example/shop-adapter.ts`](example/shop-adapter.ts).

### Rules your adapter must follow

- **Prices are strings**: `"450.00"`, never numbers. One currency for the whole store.
- **Filters match the same variant.** A search for a black XL must not return a shirt that has a black L and a red XL. `productMatches(product, request.filters)` checks this for products already loaded. The category filter includes subcategories: `categoryAndChildren(categories, code)` lists them.
- **Only published products**, in search, details and similar products.
- **Plain-text descriptions.** `plainText(html)` removes HTML.
- **A product without options has one variant** with no attributes.
- `price` and `inStock` of a product are the lowest variant price and "any variant in stock": `summarizeVariants(variants)` gives both.
- `minQuantity` and `maxQuantity` are the limits of one order, not stock levels.
- `orderStatus` returns `null` both for an unknown order and for a phone that does not match: order numbers must not be guessable. `samePhone(a, b)` compares phone numbers written differently.
- Throw `ContractError` for an answer the contract defines, for example `throw new ContractError('out_of_stock', 'Sold out', { items })`. Any other error becomes `500 internal_error`; its message goes to your logs only.

### What the connector does for you

- Checks every request's signature (HMAC-SHA256 of the raw body, five-minute clock window, both secrets during a rotation).
- Refuses unsigned requests on the order routes, and on every route if you set `requireSignature: true`.
- Validates RisoBuddy's requests and **your adapter's answers** against the contract. An answer with a mistake becomes `500 internal_error` with the field named in your logs, instead of a wrong card in the chat.
- Drops search results that break the same-variant rule, and the product itself from similar products.
- Builds quotes from your products and delivery options: current prices, stock, order quantity limits, minimum orders, and line names with your attribute labels. Pass `quote` in the adapter to calculate them yourself.
- Quotes each order again before `placeOrder` and refuses it with `quote_changed` if the total changed.
- Calls `placeOrder` once per `Idempotency-Key`: a retry gets the first answer.
- Rate limits each client: 600 signed and 60 unsigned requests a minute by default.
- Removes `stockQuantity` from every answer unless you set `stockQuantity: true`.

## Options

| Option | Default | |
| ------ | ------- | - |
| `secret` | required | The secret from the dashboard. During a rotation, `[newSecret, oldSecret]` |
| `adapter` | required | |
| `requireSignature` | `false` | Require signed requests on the product routes too |
| `stockQuantity` | `false` | Send exact stock levels |
| `platform` | `{ name: 'node' }` | Shown in the dashboard: `{ name: 'my-shop', version: '2.3.0' }` |
| `rateLimit` | `{ signedPerMinute: 600, unsignedPerMinute: 60 }` | `false` to turn off |
| `idempotencyStore` | in memory | **Required when the store runs several processes or servers** |
| `catalogCacheSeconds` | `60` | |
| `onError` | `console.error` | Adapter errors and answers that break the contract |
| `clientIp` | socket address | The client address for rate limiting, e.g. from your proxy's header |

### Several processes or servers

Order answers are remembered in memory by default. With several processes, give the connector a shared `idempotencyStore` (two functions, `get` and `set`, on Redis or your database), and also store `order.idempotencyKey` with the order under a unique constraint in `placeOrder`, so two retries reaching two processes at the same moment cannot both create an order.

Rate limits are also per process; put a limit in your proxy if you need a shared one.

## Secret rotation

When you press **New secret** in the dashboard, RisoBuddy keeps using the old secret for 24 hours. Deploy with both, then remove the old one:

```js
risobuddyMiddleware({ secret: [process.env.RISOBUDDY_SECRET, process.env.RISOBUDDY_PREVIOUS_SECRET], adapter });
```

## Testing on your machine

You do not need RisoBuddy's code. Test in two steps:

1. **Contract test suite, offline.** Start your store locally and run the suite against it (next section). It checks every route, signature and answer format without RisoBuddy. Use any secret, the same one in your store's environment and in the command.
2. **The real chat, through a tunnel.** The live RisoBuddy only connects to public `https://` addresses, and it cannot reach `localhost` on your machine. Give your local store a temporary public address with a tunnel:

   ```sh
   cloudflared tunnel --url http://localhost:3000   # or: ngrok http 3000
   ```

   In the RisoBuddy dashboard, open **Store**, connect the tunnel's `https://` address followed by the path where the connector is mounted (for example `/api`), put the secret in your environment and press **Test connection**. Then add the widget's script to a page of your local store and try a search, Add to cart and an order. The tunnel's address changes each time it starts: connect again with the new one, or use a named tunnel with a fixed address.

## Contract test suite

The suite checks over HTTP that a store answers the contract: signatures, formats, the same-variant rule, quotes, errors. It works with any store, in any language.

```sh
RISOBUDDY_SECRET=... npx risobuddy-contract-test --url https://shop.example
```

`--url` is where `/risobuddy/v1` starts (WooCommerce: `https://shop.example/wp-json`). It only reads, unless you add `--create-orders`, which places test orders to check ordering and idempotency: use it against a test store only. The suite needs at least one published product with a variant in stock.

It is also a function, for a store's own tests:

```js
import { runContractSuite } from '@risobuddy/store-connector/testing';

const result = await runContractSuite({ baseUrl: 'http://localhost:4000', secret, createOrders: true });
assert.ok(result.passed, JSON.stringify(result.results.filter((r) => r.status === 'failed')));
```

Connectors in other languages can check their signing code against the values in `@risobuddy/store-connector/signing-vectors.json`, computed independently.

## Example store

```sh
npm install
RISOBUDDY_SECRET=example-secret npm run example        # http://localhost:4000
RISOBUDDY_SECRET=example-secret npm run contract-test -- --url http://localhost:4000 --create-orders
```

To try it with RisoBuddy, connect it in the dashboard as a **Node** store at `http://localhost:4000` (outside production RisoBuddy accepts `http://localhost`), then start the example with the secret the dashboard shows.

## Development

```sh
npm test            # node --test, no build needed (Node 22.18+ runs the TypeScript directly)
npm run typecheck
npm run format
npm run build       # dist/, published to npm
```

Keep `src/contract.ts` identical to the RisoBuddy backend's `contract.types.ts`, and `src/version.ts` equal to `package.json`. After a release, update `LATEST_CONNECTORS` in the backend's `store-connection.service.ts`.
