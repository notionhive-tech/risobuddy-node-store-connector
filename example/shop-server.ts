import { createServer, type Server } from 'node:http';
import { risobuddyMiddleware } from '../src/index.ts';
import { products } from './shop-data.ts';
import { shopAdapter } from './shop-adapter.ts';

// The example shop: a plain Node HTTP server with its own product pages, plus the RisoBuddy
// routes added by the connector's middleware.
export function createShopServer(options: {
  // [current secret] or, during a rotation, [new secret, old secret].
  secrets: string[];
  publicUrl: string;
  stockQuantity?: boolean;
}): Server {
  const { publicUrl } = options;
  const risobuddy = risobuddyMiddleware({
    secret: options.secrets,
    adapter: shopAdapter(publicUrl),
    platform: { name: 'example-shop', version: '1.0.0' },
    stockQuantity: options.stockQuantity ?? false,
  });

  return createServer((req, res) => {
    risobuddy(req, res, () => {
      // The shop's own pages, untouched by the connector.
      const url = new URL(req.url ?? '/', publicUrl);
      const page = /^\/product\/([^/]+)$/.exec(url.pathname);
      const product = page && products.find((p) => p.slug === page[1] && p.published);
      if (product) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(
          `<!doctype html><title>${product.name}</title><h1>${product.name}</h1>${product.descriptionHtml}`,
        );
      }
      const image = /^\/images\/(\d+)\.svg$/.exec(url.pathname);
      if (image) {
        res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
        return res.end(
          `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="#e5e7eb"/><text x="150" y="160" font-size="40" text-anchor="middle" fill="#374151">#${image[1]}</text></svg>`,
        );
      }
      if (url.pathname === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(
          `<!doctype html><title>Example shop</title><h1>Example shop</h1><ul>${products
            .filter((p) => p.published)
            .map((p) => `<li><a href="/product/${p.slug}">${p.name}</a></li>`)
            .join('')}</ul>`,
        );
      }
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
    });
  });
}
