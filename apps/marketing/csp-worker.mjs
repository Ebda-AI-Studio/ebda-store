const ENFORCED_CSP = 'content-security-policy';
const REPORT_ONLY_CSP = 'content-security-policy-report-only';

function assetRequest(request) {
  // Don't let a cached pre-rollout document revalidate against the unmodified asset's ETag.
  // Pages are slash/extensionless routes or .html exports; other assets keep their revalidation.
  if (request.method !== 'GET' || !/(?:\/[^/.]*|\.html)$/i.test(new URL(request.url).pathname)) {
    return request;
  }
  if (!['if-none-match', 'if-modified-since', 'range'].some(name => request.headers.has(name))) {
    return request;
  }
  const unvalidated = new Request(request);
  for (const name of ['if-none-match', 'if-modified-since', 'range']) {
    unvalidated.headers.delete(name);
  }
  return unvalidated;
}

export default {
  async fetch(request, env) {
    const asset = await env.ASSETS.fetch(assetRequest(request));
    if (
      request.method !== 'GET' ||
      !asset.body ||
      (asset.status !== 200 && asset.status !== 404) ||
      !/^text\/html(?:\s*;|$)/i.test(asset.headers.get('content-type') ?? '')
    ) {
      return asset;
    }

    const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
    const headers = new Headers(asset.headers);
    const currentScriptSrc = headers
      .get(ENFORCED_CSP)
      ?.match(/(?:^|;)\s*script-src\s+([^;]+)/)?.[1];
    const sources = (currentScriptSrc ?? "'self'")
      .trim()
      .split(/\s+/)
      .filter(source => source !== "'unsafe-inline'" && source !== "'unsafe-eval'");
    // Report only on scripts: style attributes and all other directives stay under _headers.
    headers.set(
      REPORT_ONLY_CSP,
      `script-src ${sources.join(' ')} 'nonce-${nonce}' 'strict-dynamic'; script-src-attr 'none'`
    );
    headers.set('cache-control', 'no-store');
    for (const name of ['etag', 'last-modified', 'content-length', 'accept-ranges']) {
      headers.delete(name);
    }

    // Only rewrite immutable, first-party build output from ASSETS, never user/remote HTML.
    // With strict-dynamic, parser-inserted external scripts need the nonce too.
    return new HTMLRewriter()
      .on('script', {
        element(script) {
          const type = script.getAttribute('type')?.trim().toLowerCase();
          if (type !== 'application/ld+json' && type !== 'application/json') {
            script.setAttribute('nonce', nonce);
          }
        },
      })
      .transform(
        new Response(asset.body, { status: asset.status, statusText: asset.statusText, headers })
      );
  },
};
