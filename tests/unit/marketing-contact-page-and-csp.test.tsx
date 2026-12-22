/**
 * /contact page wiring + the marketing CSP for the enquiry form (Ruling CONTACT-FORM-1): the form is on both locales,
 * About's talk CTA goes there, and the CSP lets a form post to the API origin and nothing else (no extra script or
 * connect origins were added; no third-party bot widget is used).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { BRAND, BRAND_API_URL } from '../../packages/shared/src/brand';
import { ContactPage } from '../../apps/marketing/src/components/ContactPage';

const MK = path.resolve(__dirname, '../../apps/marketing');

describe('/contact renders the form in both locales', () => {
  for (const l of ['ar', 'en'] as const) {
    it(`${l}: one h1, a form posting to the API, and the other ways to reach us`, () => {
      const html = renderToStaticMarkup(<ContactPage locale={l} />);
      expect(html.match(/<h1/g)).toHaveLength(1);
      expect(html).toContain(`action="${BRAND_API_URL}/api/v1/public/contact/enquiry"`);
      expect(html).toContain('name="website"');
      expect(html).toContain('mailto:ahlan@ebda.app');
    });
  }
  it('Arabic uses Egyptian copy and English is English', () => {
    expect(renderToStaticMarkup(<ContactPage locale="ar" />)).toContain('هنرد عليك خلال يوم عمل');
    expect(renderToStaticMarkup(<ContactPage locale="en" />)).toContain('within one working day');
  });
  it('the form sends studio-service enquiries to the company site, with one line', () => {
    expect(renderToStaticMarkup(<ContactPage locale="ar" />)).toContain(
      `href="https://${BRAND.hosts.company}/contact/"`
    );
    expect(renderToStaticMarkup(<ContactPage locale="en" />)).toContain(
      `href="https://${BRAND.hosts.company}/en/contact/"`
    );
  });
});

describe('marketing CSP (public/_headers)', () => {
  const headers = readFileSync(path.join(MK, 'public/_headers'), 'utf8');
  const csp = /Content-Security-Policy:\s*(.+)/.exec(headers)![1];
  const dir = (n: string) =>
    csp
      .split(';')
      .map(s => s.trim())
      .find(s => s.startsWith(`${n} `));

  it('keeps frame-ancestors none and lets forms post to self + the API origin only', () => {
    expect(dir('frame-ancestors')).toBe("frame-ancestors 'none'");
    expect(dir('form-action')).toBe(`form-action 'self' ${BRAND_API_URL}`);
  });
  it('S6: has a default-src floor and a script-src limited to self plus the consent-gated tracker hosts (no eval)', () => {
    expect(dir('default-src')).toBe("default-src 'self'");
    // exactly the tracker hosts, derived and guarded by tests/unit/marketing-csp-trackers.test.ts
    expect(dir('script-src')).toBe(
      "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://connect.facebook.net https://eu-assets.i.posthog.com https://static.cloudflareinsights.com"
    );
    expect(dir('script-src-attr')).toBe("script-src-attr 'none'");
    expect(dir('object-src')).toBe("object-src 'none'");
    expect(dir('base-uri')).toBe("base-uri 'self'");
  });
  it('does not widen connect or frame sources for the form', () => {
    // the form adds nothing: the extra hosts are the tracker beacons (marketing-csp-trackers.test.ts)
    expect(dir('connect-src')).toBe(
      "connect-src 'self' blob: https://api.ebda.app https://www.facebook.com https://connect.facebook.net https://eu.i.posthog.com https://eu-assets.i.posthog.com https://cloudflareinsights.com"
    );
    expect(dir('frame-src')).toBe("frame-src 'none'");
    expect(csp).not.toMatch(/\*|(?<!wasm-)unsafe-eval|turnstile|challenges\./i);
  });
  it('the form does not load any third-party script', () => {
    const src = readFileSync(path.join(MK, 'src/components/ContactForm.tsx'), 'utf8');
    expect(src).not.toMatch(/<script|turnstile|recaptcha|hcaptcha/i);
    expect(src).toContain('CONTACT_HONEYPOT_FIELD');
  });
  // the form ran the page over its script budget: its words in both languages must not be in the browser bundle
  it('the form takes its words from the page, never from the two-language copy', () => {
    const src = readFileSync(path.join(MK, 'src/components/ContactForm.tsx'), 'utf8');
    expect(src).not.toContain('CONTACT_FORM_COPY');
    // only the type may come from that module: a value import would put the copy back in reach of the bundle
    expect(src).not.toMatch(/^import \{[^}]*\} from '\.\.\/lib\/contact-form-copy';/m);
  });
});

describe('marketing Meta Pixel has no noscript fallback', () => {
  // main allow-lists the consented tracker hosts (guarded by marketing-csp-trackers.test.ts), so the old 'no CSP entry' assertion is gone.
  it('no noscript <img> pixel fallback anywhere in the marketing source (it fires without consent)', () => {
    const walk = (d: string): string[] =>
      readdirSync(d, { withFileTypes: true }).flatMap(e =>
        e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]
      );
    for (const f of walk(path.join(MK, 'src')).filter(f => /\.(tsx?|css)$/.test(f))) {
      const src = readFileSync(f, 'utf8');
      expect(src, f).not.toMatch(/facebook\.com\/tr\b/);
      expect(src, f).not.toMatch(/fbevents|connect\.facebook/);
    }
  });
});
