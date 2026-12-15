import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  createConnector,
  MAX_BODY_BYTES,
  type ConnectorOptions,
  type ConnectorResponse,
} from './connector.ts';

// The connector for Node's own HTTP servers and the frameworks built on them (Express,
// Connect, Fastify's middie, Koa with a bridge). For frameworks built on the Fetch API
// (Hono, Next.js route handlers, Bun, Deno) use `risobuddyFetchHandler`.

export interface HttpOptions extends ConnectorOptions {
  // The client address for rate limiting. Default: the socket's address. Behind a proxy,
  // read the proxy's header here (only if the proxy sets it).
  clientIp?: (req: IncomingMessage) => string | undefined;
}

type Next = (error?: unknown) => void;

// Express-style middleware: `app.use(risobuddyMiddleware({ secret, adapter }))`.
// Requests outside /risobuddy/v1/ go to `next()`; without `next` they get a 404.
//
// The signature covers the RAW body, so mount it before body parsers such as express.json(),
// or keep the raw body (`express.json({ verify: (req, _res, buf) => (req.rawBody = buf) })`).
export function risobuddyMiddleware(options: HttpOptions) {
  const connector = createConnector(options);
  const onError = options.onError ?? ((error: unknown) => console.error('[risobuddy]', error));

  return async (req: IncomingMessage, res: ServerResponse, next?: Next): Promise<void> => {
    const url = (req as { originalUrl?: string }).originalUrl ?? req.url ?? '/';
    if (!url.includes('/risobuddy/v1/')) {
      if (next) return next();
      return send(res, { status: 404, headers: {}, body: '' });
    }
    try {
      const rawBody = await readRawBody(req);
      if (rawBody === TOO_LARGE) {
        return send(res, {
          status: 400,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify({
            error: { code: 'bad_request', message: 'The request body is too large' },
          }),
        });
      }
      const response = await connector.handle({
        method: req.method ?? 'GET',
        url,
        headers: req.headers,
        rawBody,
        clientIp: options.clientIp ? options.clientIp(req) : req.socket.remoteAddress,
      });
      if (!response) return next ? next() : send(res, { status: 404, headers: {}, body: '' });
      send(res, response);
    } catch (error) {
      onError(error, { route: 'http' });
      if (!res.headersSent) {
        send(res, {
          status: 500,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify({
            error: { code: 'internal_error', message: 'The store failed to answer' },
          }),
        });
      }
    }
  };
}

const TOO_LARGE = Symbol('too large');

// The body exactly as it arrived. A body parser that already ran must have kept it.
async function readRawBody(req: IncomingMessage): Promise<Buffer | string | typeof TOO_LARGE> {
  const kept = (req as { rawBody?: unknown }).rawBody;
  if (typeof kept === 'string' || Buffer.isBuffer(kept)) return kept;
  const body = (req as { body?: unknown }).body;
  if (typeof body === 'string' || Buffer.isBuffer(body)) return body;
  if (req.readableEnded) {
    if (body === undefined) return '';
    throw new Error(
      'RisoBuddy connector: the request body was already parsed, so its signature cannot be checked. ' +
        'Mount risobuddyMiddleware() before express.json(), or keep the raw body in req.rawBody.',
    );
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) {
      req.resume();
      return TOO_LARGE;
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

function send(res: ServerResponse, response: ConnectorResponse): void {
  res.writeHead(response.status, response.headers);
  res.end(response.body);
}
