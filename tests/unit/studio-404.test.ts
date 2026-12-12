/**
 * 404-1b: reserved / unserved hosts under .ebda.app answer with Ebda AI Studio's branded page, never plain text.
 * Per host: status, noindex, the search box, the right links, language, and that no store is ever named.
 */
import { describe, it, expect } from 'vitest';
import { NextRequest } from 'next/server';
import { middleware } from '../../apps/web/middleware';

function hit(host: string, path = '/', headers: Record<string, string> = {}) {
  return middleware(new NextRequest(`https://${host}${path}`, { headers: { host, ...headers } }));
}

describe('studio pages on hosts nobody serves', () => {
  // Public-copy rule (Ahmad 2026-11-11): only CRM and ERP are ever "coming soon". Held labels answer the neutral reserved page.
  it.each(['invite.ebda.app', 'ads.ebda.app', 'quote.ebda.app'])(
    '%s: reserved page, never a coming-soon announcement',
    async host => {
      const res = hit(host, '/', { 'accept-language': 'en-US,en;q=0.9' });
      const html = await res.text();
      expect(html).not.toMatch(/Ebda (Invite|Ads|Quote Studio)|ابدأ (إنفايت|آدز|ستوديو للتسعير)/);
      expect(html).not.toMatch(/<h1>[^<]*coming soon/i);
    }
  );

  // CRM-ERP-FORWARD-1 (Ahmad 2026-12-08): crm and erp are not announced; they forward to the platform home, temporarily (302).
  it.each(['crm.ebda.app', 'erp.ebda.app'])(
    '%s: 302 to https://ebda.app/, no page, no cache',
    host => {
      const res = hit(host, '/some/path?x=1', { 'accept-language': 'en-US,en;q=0.9' });
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('https://ebda.app/');
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
  );

  it('a different reserved name keeps its reserved page (only crm and erp forward)', async () => {
    const res = hit('hub.ebda.app', '/', { 'accept-language': 'en-US,en;q=0.9' });
    expect(res.status).toBe(200);
    expect(res.headers.get('location')).toBeNull();
    expect(await res.text()).toContain('This address is reserved by Ebda AI Studio.');
  });

  // Reserved addresses keep the sentence and the search box
  it.each([
    ['hub.ebda.app', 'This address is reserved by Ebda AI Studio.'],
    ['id.ebda.app', 'This address is reserved by Ebda AI Studio.'],
  ])('%s: 200 reserved page, noindex, search box, live links', async (host, line) => {
    const res = hit(host, '/', { 'accept-language': 'en-US,en;q=0.9' });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-robots-tag')).toContain('noindex');
    const html = await res.text();
    expect(html).toContain(line);
    expect(html).toMatch(
      /<form class="search" role="search" action="https:\/\/help\.ebda\.app\/en\/search\/"/
    );
    for (const href of [
      'https://ebda.app/',
      'https://status.ebda.app/',
      'https://docs.ebda.app/',
    ]) {
      expect(html).toContain(`href="${href}"`);
    }
  });

  // Ebda Chat is live (WHATSAPP-HOST-REDIRECT-1): its other names redirect, wa itself is never "coming soon"
  it.each(['whatsapp.ebda.app', 'chat.ebda.app'])('%s: 301 to wa.ebda.app', host => {
    const res = hit(host, '/x?y=1');
    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe('https://wa.ebda.app/x?y=1');
  });
  it('wa.ebda.app reaching this Worker is a 404, never "Ebda Chat is coming soon"', async () => {
    const res = hit('wa.ebda.app', '/', { 'accept-language': 'en' });
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('Ebda Chat is coming soon');
  });

  it.each(['app.ebda.app', 'admin.ebda.app', 'billing.ebda.app', 'ab.ebda.app'])(
    '%s: a REAL 404 (not a soft 200), noindex, branded html',
    async host => {
      const res = hit(host);
      expect(res.status).toBe(404);
      expect(res.headers.get('content-type')).toContain('text/html');
      expect(res.headers.get('x-robots-tag')).toContain('noindex');
      const html = await res.text();
      expect(html).toContain('الصفحة اللي بتدوّر عليها مش موجودة.'); // Arabic is the default
      expect(html).toContain('dir="rtl"');
      expect(html).toContain('role="search"');
    }
  );

  it('English on request, Egyptian Arabic otherwise, ?lang wins', async () => {
    const en = await hit('app.ebda.app', '/', { 'accept-language': 'en' }).text();
    expect(en).toContain('The page you&#39;re looking for can&#39;t be found.');
    expect(en).toContain('dir="ltr"');
    const forced = await hit('app.ebda.app', '/?lang=ar', { 'accept-language': 'en' }).text();
    expect(forced).toContain('dir="rtl"');
  });

  it('reserved pages carry no orange', async () => {
    const html = await hit('invite.ebda.app').text();
    expect(html.toLowerCase()).not.toMatch(/orange|#ff6e01|#f60|#ff8c00/);
  });

  it('is calm: no orange anywhere, one script (the help typeahead), locked-down CSP', async () => {
    const res = hit('hub.ebda.app');
    const html = await res.text();
    expect(html.toLowerCase()).not.toMatch(/orange|#ff6e01|#f60|#ff8c00/);
    expect(html.match(/<script/g)).toHaveLength(1);
    expect(html).toContain('<script src="https://help.ebda.app/assets/typeahead.js" defer>');
    expect(html).toContain('data-sources=');
    expect(html).toContain('https://docs.ebda.app/search-index.en.json');
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain('script-src https://help.ebda.app');
  });

  it('never names or suggests a store', async () => {
    const html = await hit('app.ebda.app').text();
    expect(html).not.toMatch(/storedemo|\.ebda\.app\/products/);
  });

  it('junk hosts stay a plain 404 (no studio page for an IP or another zone)', async () => {
    for (const host of ['127.0.0.1', 'localhost', 'a.b.ebda.app']) {
      const res = hit(host);
      expect(res.status).toBe(404);
      expect(res.headers.get('content-type')).toContain('text/plain');
    }
  });
});
