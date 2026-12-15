import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createConnector, sign, type ConnectorOptions } from '../src/index.ts';
import { orders } from '../example/shop-data.ts';
import { createShopServer } from '../example/shop-server.ts';
import { shopAdapter } from '../example/shop-adapter.ts';

export const SECRET = 'test-secret-0123456789';

// A connector around the example shop, called directly without HTTP.
export function exampleConnector(overrides: Partial<ConnectorOptions> = {}) {
  orders.clear();
  const connector = createConnector({
    secret: SECRET,
    adapter: shopAdapter('https://shop.example'),
    onError: () => {},
    ...overrides,
  });
  return {
    connector,
    async request(
      method: 'GET' | 'POST',
      path: string,
      init: {
        body?: unknown;
        raw?: string;
        secret?: string | null;
        headers?: Record<string, string>;
        prefix?: string;
        clientIp?: string;
      } = {},
    ) {
      const rawBody = init.raw ?? (init.body === undefined ? '' : JSON.stringify(init.body));
      const timestamp = Math.floor(Date.now() / 1000);
      const secret = init.secret === undefined ? SECRET : init.secret;
      const headers: Record<string, string> = { ...init.headers };
      if (secret) {
        headers['x-risobuddy-timestamp'] = String(timestamp);
        headers['x-risobuddy-signature'] = sign(
          secret,
          timestamp,
          method,
          `/risobuddy/v1${path}`,
          rawBody,
        );
      }
      const response = await connector.handle({
        method,
        url: `${init.prefix ?? ''}/risobuddy/v1${path}`,
        headers,
        rawBody,
        clientIp: init.clientIp ?? '127.0.0.1',
      });
      if (!response) throw new Error('not handled');
      return { ...response, json: response.body ? JSON.parse(response.body) : undefined };
    },
  };
}

// The example shop on a free local port.
export async function startExampleShop(options: { stockQuantity?: boolean } = {}) {
  orders.clear();
  let server: Server | undefined;
  const placeholder = 'http://127.0.0.1';
  server = createShopServer({ secrets: [SECRET], publicUrl: placeholder, ...options });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server!.closeAllConnections();
        server!.close(() => resolve());
      }),
  };
}

export const orderBody = (overrides: Record<string, unknown> = {}) => ({
  items: [{ productId: '101', variantId: '101-BLK-M', quantity: 2 }],
  deliveryOptionId: 'inside-dhaka',
  customer: {
    name: 'Rahim Uddin',
    phone: '+8801712345678',
    address: { line1: 'House 1, Road 2', area: 'Dhanmondi', city: 'Dhaka' },
  },
  expectedTotal: { amount: '960.00', currency: 'BDT' },
  paymentMethod: 'cod',
  ...overrides,
});
