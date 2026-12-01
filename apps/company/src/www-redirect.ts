/**
 * www.<company host> -> <company host> (301, path and query kept). Deployed as its own Worker (wrangler.www.jsonc) so the
 * company site itself stays static-assets-only. The apex is derived from the request host, so no host literal lives here.
 */
export default {
  fetch(request: Request): Response {
    const url = new URL(request.url);
    if (!url.hostname.startsWith('www.')) return new Response('Not found', { status: 404 });
    url.hostname = url.hostname.slice('www.'.length);
    url.protocol = 'https:';
    url.port = '';
    return new Response(null, {
      status: 301,
      headers: { Location: url.toString(), 'Cache-Control': 'public, max-age=3600' },
    });
  },
};
