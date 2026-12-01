import { BRAND } from '@ebda/shared/brand';

/**
 * www.<company host> -> <company host> (301, path and query kept). Deployed as its own Worker (wrangler.www.jsonc) so the
 * company site itself stays static-assets-only. The target is ALWAYS `BRAND.hosts.company`: only the exact `www.` host of
 * the company is redirected, any other Host header gets a 404 and never a redirect (no open or off-brand redirect).
 */
export default {
  fetch(request: Request): Response {
    const url = new URL(request.url);
    if (url.hostname !== `www.${BRAND.hosts.company}`)
      return new Response('Not found', { status: 404 });
    const target = new URL(`https://${BRAND.hosts.company}${url.pathname}${url.search}`);
    return new Response(null, {
      status: 301,
      headers: { Location: target.toString(), 'Cache-Control': 'public, max-age=3600' },
    });
  },
};
