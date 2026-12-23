/**
 * WISHLIST-UNIT-1222: money leaves the API in piastres. Every page formats piastres, so a route that turns an amount into pounds
 * shows it 100 times too small (the wishlist sent 250 and the page read 2.50). Pounds as a NUMBER are for a file a person opens or
 * for another company's API only: each place that makes one is listed here with its count and its reason, and a new one fails.
 *
 * Not seen by this guard: pounds as TEXT (`minorToDecimalString` alone, for a sentence; the page's formatter takes numbers), and a
 * payment provider's own requests (services/payment-providers).
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { expectNoStale } from '../helpers/ratchet';

const SRC = path.resolve(__dirname, '../../apps/api/src');

const ALLOWED: Record<string, { count: number; why: string }> = {
  'routes/admin.routes.ts': { count: 1, why: 'orders spreadsheet' },
  'routes/bulk.routes.ts': { count: 3, why: 'products spreadsheet' },
  'routes/customers.routes.ts': { count: 7, why: 'customer spreadsheets' },
  'routes/finance.routes.ts': { count: 19, why: 'accounting spreadsheets' },
  'routes/order.routes.ts': { count: 9, why: 'orders spreadsheet' },
  'services/loyalty.service.ts': { count: 1, why: 'points earned per pound, never sent' },
  'services/pixels-capi.service.ts': { count: 3, why: 'Meta and TikTok take pounds' },
};

const TO_POUNDS = /\bfromMinor\(|\bNumber\(\s*minorToDecimalString\(/g;
/** A route has no other reason to divide by a hundred. */
const BY_HAND = /\/\s*100(?![\d_])/g;

/** Comments may name the functions. */
const code = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');

function poundsMadeIn(file: string, src: string): number {
  const text = code(src);
  const byHand = file.startsWith('routes/') ? (text.match(BY_HAND)?.length ?? 0) : 0;
  return (text.match(TO_POUNDS)?.length ?? 0) + byHand;
}

const files = ['routes', 'lib', 'services'].flatMap(dir =>
  (readdirSync(path.join(SRC, dir), { recursive: true }) as string[])
    .map(f => `${dir}/${f.split(path.sep).join('/')}`)
    .filter(
      f =>
        f.endsWith('.ts') &&
        !/\.(test|spec|d)\.ts$/.test(f) &&
        !f.startsWith('services/payment-providers/')
    )
);
const found = new Map(
  files
    .map(f => [f, poundsMadeIn(f, readFileSync(path.join(SRC, f), 'utf8'))] as const)
    .filter(([, n]) => n > 0)
);

describe('money leaves the API in piastres', () => {
  it('no new place turns an amount into pounds', () => {
    expect(files.length).toBeGreaterThan(300);
    const grown = [...found]
      .filter(([f, n]) => n > (ALLOWED[f]?.count ?? 0))
      .map(([f, n]) => `${f}: ${n}, allowed ${ALLOWED[f]?.count ?? 0}`);
    expect(
      grown,
      'send the stored piastres; the page formats them. Only a spreadsheet or another company takes pounds: then list it above'
    ).toEqual([]);
  });

  it('the list names only what is there', () => {
    expectNoStale(
      Object.entries(ALLOWED)
        .filter(([f, a]) => (found.get(f) ?? 0) < a.count)
        .map(([f]) => f),
      'fewer places than listed: lower the count'
    );
  });

  it.each([
    ['lib/wishlist-card.ts', 'return { price: fromMinor(p.price) };', 1],
    ['services/x.service.ts', 'total: Number(minorToDecimalString(o.total)),', 1],
    ['routes/x.routes.ts', 'res.json({ price: p.price / 100 });', 1],
    ['routes/x.routes.ts', 'take: limit / 1000', 0],
    ['lib/x.ts', '// was fromMinor(p.price)\nprice: p.price,', 0],
    ['lib/x.ts', 'message: `${minorToDecimalString(min)} EGP`', 0],
  ])('%s with `%s` counts %i', (file, src, n) => {
    expect(poundsMadeIn(file, src)).toBe(n);
  });
});
