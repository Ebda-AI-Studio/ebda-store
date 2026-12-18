import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ar from '../../apps/admin/src/i18n/messages/ar.json';
import en from '../../apps/admin/src/i18n/messages/en.json';
import {
  CORE_NAMESPACES,
  ROUTE_NAMESPACES,
} from '../../apps/admin/src/i18n/route-namespaces.generated';
import {
  namespacesFor,
  pickNamespaces,
  routeKeyFor,
  UNMATCHED_ROUTE,
} from '../../apps/admin/src/i18n/route-messages';
import {
  analyse,
  familyNamespaces,
  isRedirectOnlyPage,
  namedByImporter,
  readFacts,
} from '../../apps/admin/scripts/i18n-route-namespaces';

/**
 * ADMIN PAGE WEIGHT (audit 2026-12-17 items 20 + 22). The admin used to put its whole text catalogue in the HTML of
 * every page (login: 841 KB raw / 214 KB br, ~830 KB of it texts). The server now sends the active language and only
 * the namespaces the route renders; the rest is fetched on a soft navigation (AdminIntlProvider).
 *
 *  1. SUFFICIENT: the committed route table covers every namespace a route's import graph uses. A route that gains a
 *     `useT('x')` without `npm run gen:i18n-routes -w apps/admin` would render raw keys, so it fails here, by name.
 *  2. BUDGET: the text payload of the entry page, of every route and of the always-sent core is capped. Numbers below.
 */
const ADMIN = resolve(__dirname, '../../apps/admin');
const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v));
const payload = (catalogue: Record<string, unknown>, route: string) =>
  bytes(pickNamespaces(catalogue, namespacesFor(route)));

describe('the committed route table covers what each route renders', () => {
  const fresh = analyse(ADMIN);

  it('core covers the root layout', () => {
    const missing = fresh.core.filter(n => !CORE_NAMESPACES.includes(n));
    expect(missing, 'run: npm run gen:i18n-routes -w apps/admin').toEqual([]);
  });

  it('every route lists every namespace its import graph uses (extra ones are harmless)', () => {
    const problems: string[] = [];
    for (const [route, need] of Object.entries(fresh.routes)) {
      const have = ROUTE_NAMESPACES[route];
      if (!have) {
        problems.push(`${route}: not in the table`);
        continue;
      }
      const lacking = need.filter(n => !have.includes(n));
      if (lacking.length) problems.push(`${route}: missing ${lacking.join(', ')}`);
    }
    expect(problems, 'run: npm run gen:i18n-routes -w apps/admin').toEqual([]);
  });

  it('no route in the table lost its page (dead rows are removed by the generator)', () => {
    const gone = Object.keys(ROUTE_NAMESPACES).filter(r => !(r in fresh.routes));
    expect(gone, 'run: npm run gen:i18n-routes -w apps/admin').toEqual([]);
  });

  it('every namespace named exists in both catalogues', () => {
    const named = new Set([...CORE_NAMESPACES, ...Object.values(ROUTE_NAMESPACES).flat()]);
    for (const n of named) {
      expect(n in ar, `${n} missing from ar.json`).toBe(true);
      expect(n in en, `${n} missing from en.json`).toBe(true);
    }
  });
});

describe('the walker', () => {
  it('reads literal, dotted, template and object-form namespaces; skips comments', () => {
    const f = readFacts(`
      // const t = useT('commented');
      const a = useT('orders.status');
      const b = useTranslations("products");
      const c = useT(\`products.recommendations.\${kind}\`);
      const d = await getTranslations({ namespace: 'seo.meta' });
      const e = useT(ns);
    `);
    expect([...f.namespaces].sort()).toEqual(['orders', 'products', 'seo']);
    expect(f.dynamicCalls).toEqual(['ns']);
  });

  it('a "/*" inside a string (image/*) is not a comment start, and real comments are still skipped', () => {
    const f = readFacts(`
      const accept = "image/*";
      const t = useTranslations('orders');
      // useTranslations('commented')
      /* useTranslations('blocked') */
      const re = 'a//b'; const u = \`http://x/\${y}\`;
      const t2 = useTranslations('products');
    `);
    expect([...f.namespaces].sort()).toEqual(['orders', 'products']);
  });

  it('a page that only redirects has no row; a page that redirects in a branch and renders does', () => {
    expect(
      isRedirectOnlyPage(
        "import { redirect } from 'next/navigation';\nexport default function P() { redirect('/'); }"
      )
    ).toBe(true);
    expect(
      isRedirectOnlyPage(
        "export default async function P() { if (x) redirect('/a'); return <Orders id={1} />; }"
      )
    ).toBe(false);
    expect(isRedirectOnlyPage('export default function P() { return <div />; }')).toBe(false);
  });

  it('a no-argument useT() is refused, like every other namespace the walker cannot read', () => {
    expect(readFacts('const t = useT();').dynamicCalls).toEqual(['']);
    expect(readFacts("const t = useT('orders');").dynamicCalls).toEqual([]);
    // inside a comment it is not code
    expect(readFacts('// const t = useT();').dynamicCalls).toEqual([]);
  });

  describe('a run-time-namespace component: what its importer asks it to render', () => {
    const families = { order: 'orders', campaign: 'campaigns', product: 'products' };
    const badge = 'components/OrderStatusBadge.tsx';
    it('no family means the default (orders); an explicit family means its own namespace', () => {
      expect(namedByImporter('<OrderStatusBadge status={s} />', badge, families)).toEqual([
        'orders',
      ]);
      expect(
        namedByImporter('<OrderStatusBadge status={s} family="campaign" />', badge, families)
      ).toEqual(['campaigns']);
    });
    it('a file that mixes default and explicit badges needs both', () => {
      const src = `
        <OrderStatusBadge status={order.status} />
        <OrderStatusBadge status="agent" family="product" />`;
      expect(namedByImporter(src, badge, families).sort()).toEqual(['orders', 'products']);
    });
    it('a default badge whose props contain arrows and braces is still seen as default', () => {
      const src = `
        <OrderStatusBadge
          label={items.map(i => <b key={i}>{i}</b>)}
          status={s}
        />
        <OrderStatusBadge family="campaign" status={s} />`;
      expect(namedByImporter(src, badge, families).sort()).toEqual(['campaigns', 'orders']);
    });
    it('spread props or a run-time family could be anything: every family', () => {
      expect(namedByImporter('<OrderStatusBadge {...props} />', badge, families).sort()).toEqual([
        'campaigns',
        'orders',
        'products',
      ]);
      expect(
        namedByImporter('<OrderStatusBadge family={f} status={s} />', badge, families).sort()
      ).toEqual(['campaigns', 'orders', 'products']);
    });
    it('a badge in a comment does not count', () => {
      expect(
        namedByImporter(
          '// <OrderStatusBadge status={s} />\n<OrderStatusBadge family="product" status={s} />',
          badge,
          families
        )
      ).toEqual(['products']);
    });
  });

  it('follows runtime and static imports but not type-only ones', () => {
    const f = readFacts(`
      import type { A } from './types';
      import { B } from '@/components/B';
      export { C } from '../C';
      const D = dynamic(() => import('./D'));
    `);
    expect(f.imports).toEqual(['@/components/B', '../C', './D']);
  });

  it('maps a status family to its namespace', () => {
    const map = familyNamespaces(
      `  order: {\n    labelNamespace: 'orders.status',\n    statuses: {}\n  },`
    );
    expect(map).toEqual({ order: 'orders' });
  });
});

describe('matching a URL to its route', () => {
  it('matches static and dynamic segments, preferring the static one', () => {
    expect(routeKeyFor('/login')).toBe('/login');
    expect(routeKeyFor('/stores/abc-123/orders')).toBe('/stores/[id]/orders');
    expect(routeKeyFor('/stores/abc-123/orders/ord_9')).toBe('/stores/[id]/orders/[orderId]');
    expect(routeKeyFor('/stores/abc-123/orders?x=1#top')).toBe('/stores/[id]/orders');
  });

  it('an unknown URL gets the unmatched set, never an empty one', () => {
    expect(routeKeyFor('/no/such/page')).toBeNull();
    const ns = namespacesFor('/no/such/page');
    expect(ns).toEqual(
      expect.arrayContaining([...CORE_NAMESPACES, ...ROUTE_NAMESPACES[UNMATCHED_ROUTE]!])
    );
  });

  it('every page in the app resolves to its own row', () => {
    const pages: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (name === 'page.tsx') pages.push(dir);
      }
    };
    walk(join(ADMIN, 'src/app'));
    const rows = new Set(Object.keys(ROUTE_NAMESPACES));
    for (const dir of pages) {
      // a page that only redirects has no row of its own; the layouts around it still mount (see the next test)
      if (isRedirectOnlyPage(readFileSync(join(dir, 'page.tsx'), 'utf8'))) continue;
      const route =
        '/' +
        dir
          .slice(join(ADMIN, 'src/app').length + 1)
          .split('/')
          .filter(Boolean)
          .join('/');
      if (route.startsWith('/api')) continue;
      const url = route.replace(/\[[^\]]+\]/g, 'x1');
      expect(rows.has(route), `${route} has no row`).toBe(true);
      expect(routeKeyFor(url === '/' ? '/' : url), `${url} resolves to the wrong row`).toBe(route);
    }
  });
});

describe('a page that only redirects still mounts its layouts', () => {
  // /stores/<id>/hero and /dashboard answer 200 and redirect in the browser, so the store layout (banners, plan gates) renders
  // first. Its texts must be there, or a raw key shows for a moment before the redirect.
  const fresh = analyse(ADMIN);

  it('has layout texts for every redirect-only page, through a prefix row', () => {
    expect(Object.keys(fresh.redirectOnly).length).toBeGreaterThan(0);
    for (const [pattern, need] of Object.entries(fresh.redirectOnly)) {
      const url = pattern.replace(/\[[^\]]+\]/g, 'x1');
      const have = namespacesFor(url);
      const lacking = need.filter(n => !have.includes(n));
      expect(lacking, `${pattern} (${url}) lacks the texts of its layouts`).toEqual([]);
      // below the root the area has a prefix row; a page at the root falls into the unmatched row, which holds the same set
      if (pattern.split('/').filter(Boolean).length > 1)
        expect(routeKeyFor(url), `${url} has no area row`).toMatch(/\/\*$/);
    }
  });

  it('the store layout is covered for an address nothing matches under /stores/<id>/', () => {
    const storeLayout = new Set(
      [...Object.entries(fresh.redirectOnly)]
        .filter(([p]) => p.startsWith('/stores/[id]/'))
        .flatMap(([, v]) => v)
    );
    const have = namespacesFor('/stores/x1/no-such-area');
    for (const n of storeLayout) expect(have, n).toContain(n);
  });

  it('a prefix row never names a page: only the area it belongs to', () => {
    for (const key of Object.keys(ROUTE_NAMESPACES).filter(k => k.endsWith('/*')))
      expect(key).toMatch(/^\/(?:[^/]+\/)*\*$/);
  });
});

/**
 * BUDGET. Measured 2026-12-17 on this branch (JSON bytes of the picked slice, UTF-8), ar / en:
 *   whole catalogue 767,680 / 561,481 (what every page carried before)
 *   core 38,261 / 28,098 · /login 75,573 / 56,181 · largest route (/stores/[id]/orders/[orderId]) 185,295 / 136,931
 * The catalogue grew 594 KB -> 768 KB (+29%) between 2026-11-17 and 2026-12-17, ~5.8 KB a day, mostly by new screens.
 * Headroom is set at about one month of that growth (+30%..+45%) so ordinary feature work does not turn this red, while
 * the failures it exists for (the catalogue, or a big namespace, going back into every page) are 2-10x over the line.
 * A deliberate raise is a reviewed diff of these numbers with the measurement in the commit message.
 */
const BUDGET = {
  /** The page every merchant meets first (and the only one a signed-out visitor loads). */
  entryRoute: '/login',
  entryBytesAr: 100_000,
  /** Any single route, the heaviest screen included. */
  routeBytesAr: 250_000,
  /** What every page carries (the root layout's own texts). */
  coreBytesAr: 55_000,
  /** No route may carry more than this share of the whole catalogue: the "everything is back" alarm. */
  maxShareOfCatalogue: 0.4,
  /** Core stays a handful of namespaces, not a place to park shared ones. */
  coreNamespaces: 8,
};

describe('text payload budget', () => {
  const fullAr = bytes(ar);

  it('the entry page carries a fraction of the catalogue, in both languages', () => {
    expect(payload(ar, BUDGET.entryRoute)).toBeLessThanOrEqual(BUDGET.entryBytesAr);
    // English text is shorter in UTF-8: hold it to the same line scaled by the catalogue ratio, plus the same headroom.
    expect(payload(en, BUDGET.entryRoute)).toBeLessThanOrEqual(
      Math.round((BUDGET.entryBytesAr * bytes(en)) / fullAr)
    );
  });

  it('no route is heavier than the budget', () => {
    const over = Object.keys(ROUTE_NAMESPACES)
      .map(r => [r, payload(ar, r)] as const)
      .filter(([, n]) => n > BUDGET.routeBytesAr);
    expect(
      over,
      'a route went over the per-route text budget (apps/admin/scripts/i18n-route-namespaces.ts)'
    ).toEqual([]);
  });

  it('no route carries a large share of the whole catalogue', () => {
    const worst = Math.max(...Object.keys(ROUTE_NAMESPACES).map(r => payload(ar, r)));
    expect(worst / fullAr).toBeLessThan(BUDGET.maxShareOfCatalogue);
  });

  it('the always-sent core stays small', () => {
    expect(CORE_NAMESPACES.length).toBeLessThanOrEqual(BUDGET.coreNamespaces);
    expect(bytes(pickNamespaces(ar, CORE_NAMESPACES))).toBeLessThanOrEqual(BUDGET.coreBytesAr);
  });
});
