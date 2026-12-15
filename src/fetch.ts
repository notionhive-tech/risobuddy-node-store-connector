import { createConnector, MAX_BODY_BYTES, type ConnectorOptions } from './connector.ts';

// The connector for frameworks built on the Fetch API: Hono, Next.js route handlers, Bun,
// Deno, Cloudflare Workers with Node compatibility.
//
//   const risobuddy = risobuddyFetchHandler({ secret, adapter });
//   // Next.js: app/risobuddy/v1/[...path]/route.ts
//   export const GET = risobuddy, POST = risobuddy;

export interface FetchOptions extends ConnectorOptions {
  // The client address for rate limiting, for example from the platform's header.
  clientIp?: (request: Request) => string | undefined;
}

// Answers the contract's routes; any other path gets a 404 (or use `connector.handle` and
// fall through yourself).
export function risobuddyFetchHandler(
  options: FetchOptions,
): (request: Request) => Promise<Response> {
  const connector = createConnector(options);
  return async (request) => {
    const url = new URL(request.url);
    const declared = Number(request.headers.get('content-length') ?? 0);
    if (declared > MAX_BODY_BYTES) return tooLarge();
    const rawBody = new Uint8Array(await request.arrayBuffer());
    if (rawBody.byteLength > MAX_BODY_BYTES) return tooLarge();
    const response = await connector.handle({
      method: request.method,
      url: url.pathname + url.search,
      headers: Object.fromEntries(request.headers),
      rawBody,
      clientIp: options.clientIp?.(request),
    });
    if (!response) return new Response(null, { status: 404 });
    return new Response(response.body, { status: response.status, headers: response.headers });
  };
}

function tooLarge(): Response {
  return Response.json(
    { error: { code: 'bad_request', message: 'The request body is too large' } },
    { status: 400 },
  );
}
