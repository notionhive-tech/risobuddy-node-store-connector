import { createShopServer } from './shop-server.ts';

// The example shop: a plain Node HTTP server with product pages and the RisoBuddy routes.
//
//   RISOBUDDY_SECRET=<secret from the dashboard> npm run example
//
// Then connect it in the RisoBuddy dashboard (Store page) as a Node store at
// http://localhost:4000, and check it with:
//
//   RISOBUDDY_SECRET=... npm run contract-test -- --url http://localhost:4000 --create-orders

const port = Number(process.env.PORT ?? 4000);
const publicUrl = (process.env.PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/$/, '');
const secret = process.env.RISOBUDDY_SECRET;
if (!secret) {
  console.error('Set RISOBUDDY_SECRET to the secret shown when connecting the store in RisoBuddy.');
  process.exit(1);
}

const server = createShopServer({
  secrets: [secret, process.env.RISOBUDDY_PREVIOUS_SECRET ?? ''].filter(Boolean),
  publicUrl,
  stockQuantity: process.env.RISOBUDDY_STOCK_QUANTITY === 'true',
});
server.listen(port, () => {
  console.log(`Example shop on ${publicUrl}; RisoBuddy routes at ${publicUrl}/risobuddy/v1/health`);
});
