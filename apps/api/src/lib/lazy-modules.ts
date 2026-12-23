import type { RequestHandler } from 'express';
// Heavy dependencies loaded at first use instead of at module load (SP4 Stage 2).
//
// On Workers every module a bundle evaluates at boot stays in the isolate's 128 MB heap whether
// or not a request ever needs it: exceljs ~6 MB, the AWS S3 client ~3 MB. A dynamic `import()` is
// bundled by wrangler's esbuild as a lazily initialised module, so the code ships in the bundle but
// its top-level runs (and its heap is allocated) on the first call. Node behaves identically
// (CommonJS `require` on first use). Callers keep `import type` for the types.
// exceljs ships as its own Worker module (Ruling BUNDLE-BUDGET-10: apps/api/src/cf/modules/exceljs.cjs, built by
// scripts/ci/gen-exceljs-workers.mjs, uploaded by the `rules` entry of wrangler.jsonc), so its ~470 KB is not part of worker.js.
// A variable specifier is left alone by the bundler: on the Worker it resolves to the uploaded module (named relative to src/,
// wrangler `find_additional_modules`), in Node (dev, tests) to the installed package.
export const loadExcelJS = async () => {
  const nav = (globalThis as { navigator?: { userAgent?: string } }).navigator;
  const spec = nav?.userAgent === 'Cloudflare-Workers' ? './cf/modules/exceljs.cjs' : 'exceljs';
  return ((await import(/* @vite-ignore */ spec)) as { default: typeof import('exceljs') }).default;
};
/**
 * The MCP server SDK ships as its own ES Worker module too (row 3841: apps/api/src/cf/modules/mcp-sdk.mjs, built by
 * scripts/ci/gen-mcp-sdk-module.mjs), loaded on the first MCP call. A load that fails throws, so the request answers 5xx.
 */
export interface McpSdk {
  McpServer: typeof import('@modelcontextprotocol/sdk/server/mcp.js').McpServer;
  StreamableHTTPServerTransport: typeof import('@modelcontextprotocol/sdk/server/streamableHttp.js').StreamableHTTPServerTransport;
}
export const loadMcpSdk = async (): Promise<McpSdk> => {
  const nav = (globalThis as { navigator?: { userAgent?: string } }).navigator;
  if (nav?.userAgent === 'Cloudflare-Workers') {
    // Bundled, the uploaded module is named relative to src/; unbundled (the vitest workers pools) it is relative to this file.
    let failure: unknown;
    for (const spec of ['./cf/modules/mcp-sdk.mjs', '../cf/modules/mcp-sdk.mjs']) {
      try {
        return ((await import(/* @vite-ignore */ spec)) as { default: McpSdk }).default;
      } catch (err) {
        failure ??= err;
      }
    }
    throw failure;
  }
  const specs = [
    '@modelcontextprotocol/sdk/server/mcp.js',
    '@modelcontextprotocol/sdk/server/streamableHttp.js',
  ];
  const [server, transport] = await Promise.all(specs.map(s => import(/* @vite-ignore */ s)));
  return { ...server, ...transport } as McpSdk;
};
/**
 * The S3 client and presigner ship as their own ES Worker module as well (row 3841: apps/api/src/cf/modules/aws-s3.mjs, built
 * by scripts/ci/gen-s3-module.mjs from ./s3-bundle.ts), loaded on the first upload, signed link or bucket sweep: about 89 KB
 * gzip that is not part of worker.js. In Node (dev, tests) the installed packages. A load that fails throws to the caller.
 */
export const loadS3 = async (): Promise<typeof import('./s3-bundle')> => {
  const nav = (globalThis as { navigator?: { userAgent?: string } }).navigator;
  if (nav?.userAgent === 'Cloudflare-Workers') {
    // Bundled, the uploaded module is named relative to src/; unbundled (the vitest workers pools) it is relative to this file.
    let failure: unknown;
    for (const spec of ['./cf/modules/aws-s3.mjs', '../cf/modules/aws-s3.mjs']) {
      try {
        return (await import(/* @vite-ignore */ spec)) as typeof import('./s3-bundle');
      } catch (err) {
        failure ??= err;
      }
    }
    throw failure;
  }
  const specs = ['@aws-sdk/client-s3', '@aws-sdk/s3-request-presigner'];
  const [client, presigner] = await Promise.all(specs.map(s => import(/* @vite-ignore */ s)));
  return { ...client, ...presigner } as typeof import('./s3-bundle');
};
export const loadS3Presigner = loadS3;
// WebAuthn verification pulls in the @peculiar X.509/ASN.1 stack (attestation formats): only the passkey
// routes need it, so it is loaded on the first passkey request, not at Worker boot.
export const loadSimpleWebAuthn = () => import('@simplewebauthn/server');
// Web Push (with its ASN.1 and big-number code) is needed by a send, QR drawing by two-factor enrolment and by printing.
// Both are CommonJS: the module object is `default` when imported this way, and the types only declare the named functions.
export const loadWebPush = async () => {
  const m = await import('web-push');
  return (m as unknown as { default?: typeof m }).default ?? m;
};
export const loadQRCode = async () => {
  const m = await import('qrcode');
  return (m as unknown as { default?: typeof m }).default ?? m;
};

/**
 * LAZY-LOAD-COST-STANDARD-1221: mount a router whose module (and everything only it imports) is evaluated on its first request, not at
 * Worker boot. The router is called from inside the outer mount, so the stripped path and `req.params` (mergeParams) are what it
 * would have seen mounted directly. A failed load is not cached: the next request retries, this one gets the error.
 */
export function lazyRouter(load: () => Promise<RequestHandler>): RequestHandler {
  let router: RequestHandler | undefined;
  const handler: RequestHandler = (req, res, next) => {
    (async () => {
      router ??= await load();
      await router(req, res, next);
    })().catch(next);
  };
  // the static route scanners (tests/helpers/resolve-lazy-routers.ts) read the loader from here, so a lazily mounted router is walked like a static one
  (handler as unknown as Record<symbol, unknown>)[LAZY_ROUTER] = load;
  return handler;
}
/** Marks a `lazyRouter` handler with its loader; the route-table scanners in tests read it by the same registry key. */
const LAZY_ROUTER = Symbol.for('ebda.lazyRouter');
