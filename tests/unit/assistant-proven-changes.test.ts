/** The list of changes the assistant may make (smart-layer/proven-changes.ts): off by default, and never a weaker door than the admin route of the same change. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { selectTools, type Segment } from '@ebda/shared/smart-layer';
import { storeAdapter } from '@api/smart-layer/adapter';
import { withOffChangeNote } from '@api/smart-layer/off-change-note';
import { PROVEN_CHANGES } from '@api/smart-layer/proven-changes';
import { loadStoreRegistry } from '@api/smart-layer/registry';
import { changeTools } from '@api/smart-layer/tools/change-tools';
import { needsStepUp, requirementOf } from '@api/smart-layer/tools/kit';

const registry = await loadStoreRegistry();
const every = changeTools().filter(t => t.policy !== 'free');
const S = '11111111-1111-4111-8111-111111111111';
const names = (undoing: boolean) =>
  storeAdapter({ storeId: S, ai: { run: async () => ({}) }, undoing })
    .tools()
    .filter(t => t.policy !== 'free')
    .map(t => t.name)
    .sort();

/** tool -> the admin route of the same change: file, method, path. */
const TWIN: Record<string, [string, string, string]> = {
  product_create: ['product', 'post', '/'],
  product_update_fields: ['product', 'put', '/:id'],
  product_set_status: ['product', 'put', '/:id'],
  products_bulk_update: ['product', 'post', '/bulk-update'],
  product_set_categories: ['product', 'put', '/:id'],
  product_set_tags: ['product', 'put', '/:id'],
  product_add_faq: ['product', 'post', '/:id/faqs'],
  variant_update: ['variant', 'put', '/:storeId/products/:productId/variants/:variantId'],
  inventory_adjust: ['inventory', 'post', '/:storeId/inventory/adjust'],
  inventory_set_threshold: [
    'inventory',
    'put',
    '/:storeId/inventory/products/:productId/threshold',
  ],
  coupon_create: ['coupon', 'post', '/:storeId/coupons'],
  coupon_update: ['coupon', 'put', '/:storeId/coupons/:id'],
  coupon_toggle: ['coupon', 'patch', '/:storeId/coupons/:id/toggle'],
  promotion_create: ['promotion', 'post', '/:storeId/promotions'],
  promotion_toggle: ['promotion', 'patch', '/:storeId/promotions/:id/toggle'],
  shipping_rate_set: ['shipping', 'patch', '/:storeId/shipping/area-rates/:id'],
  location_add: ['locations', 'post', '/stores/:storeId/locations'],
  location_update: ['locations', 'put', '/stores/:storeId/locations/:id'],
  blog_post_draft: ['blog', 'post', '/stores/:storeId/blog'],
};
/** The middleware names between the path and the handler, plus what the whole router uses. */
function routeText([file, method, path]: [string, string, string]): string {
  const src = readFileSync(join(__dirname, `../../apps/api/src/routes/${file}.routes.ts`), 'utf8');
  const start = new RegExp(
    `\\.${method}\\(\\s*'${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}',`
  ).exec(src);
  if (!start) throw new Error(`no ${method} ${path} in ${file}.routes.ts`);
  const own = src.slice(start.index, src.indexOf('async (', start.index));
  return [own, ...(src.match(/^\w+\.use\([^;]*\);/gm) ?? [])].join('\n');
}
/** What the tool asks for less than its route. */
function weaker(
  route: string,
  g: { roles?: readonly string[]; permission?: string; feature?: string },
  stepUp: boolean
): string[] {
  const out: string[] = [];
  if (/requireMfaEnrolled/.test(route)) out.push('second factor'); // no tool can ask for it
  if (/requireRecentLogin/.test(route) && !stepUp) out.push('recent sign-in');
  const roles = /authorize\(([^)]*)\)/.exec(route)?.[1]?.match(/\w+/g);
  const permission = /requirePermission\('([^']+)'\)/.exec(route)?.[1];
  if (!roles && !permission) out.push('the route has no readable role rule');
  if (roles && !(g.roles?.length && g.roles.every(r => roles.includes(r)))) out.push('role');
  // owner only is stricter than any permission an owner holds
  const ownerOnly = g.roles?.length === 1 && g.roles[0] === 'store_admin';
  if (permission && g.permission !== permission && !ownerOnly) out.push('permission');
  const feature = /requireFeature\('([^']+)'\)/.exec(route)?.[1];
  if (feature && g.feature !== feature) out.push('plan');
  return out;
}

describe('changes the assistant may make', () => {
  it('a turn, a card and a confirm know exactly the listed tools; undo knows every one', () => {
    expect(names(false)).toEqual([...PROVEN_CHANGES].sort());
    expect(names(true)).toEqual(every.map(t => t.name).sort());
  });

  it('every listed tool asks for at least what its admin route asks for', () => {
    const found = [...PROVEN_CHANGES].flatMap(n => {
      const t = every.find(x => x.name === n);
      if (!TWIN[n] || !t) return [`${n}: no route to compare with`];
      return weaker(routeText(TWIN[n]!), requirementOf(t) ?? {}, needsStepUp(t)).map(
        w => `${n}: ${w}`
      );
    });
    expect(found).toEqual([]);
  });
  it('the comparison can fail: each missing requirement is reported', () => {
    const g = { roles: ['store_admin', 'staff'] };
    expect(weaker("requireMfaEnrolled, authorize('store_admin', 'staff')", g, true)).toEqual([
      'second factor',
    ]);
    expect(weaker("authorize('store_admin', 'staff'), requireRecentLogin", g, false)).toEqual([
      'recent sign-in',
    ]);
    expect(weaker("authorize('store_admin')", g, false)).toEqual(['role']);
    expect(weaker("requirePermission('products:write')", g, false)).toEqual(['permission']);
    expect(weaker("authorize('store_admin', 'staff'), requireFeature('x')", g, false)).toEqual([
      'plan',
    ]);
  });
});

describe('a stock check: the assistant starts none and names the screens with the button', () => {
  const ASKS = [
    'check my stock now',
    'Please scan my inventory',
    'run the dead stock scan',
    'start the low stock check',
    'افحص المخزون دلوقتي',
    'شغّل فحص البضاعة الراكدة',
    'عايز اشغّل فحص المخزون دلوقتي',
    'اعمل فحص للمخزون',
  ];
  const say = (text: string, locale: 'ar' | 'en', over: object = {}) =>
    withOffChangeNote(
      {
        status: 'answered',
        previews: [],
        segments: [{ kind: 'text', text: 'The check is running.' }] as Segment[],
        ...over,
      },
      text,
      locale,
      every,
      n => PROVEN_CHANGES.has(n),
      registry
    );

  it.each(ASKS)('never offered: %s', q => {
    const tools = storeAdapter({ storeId: S, ai: { run: async () => ({}) } }).tools();
    for (const mode of ['answer-only', 'suggest', 'act'] as const)
      for (const untrustedInContext of [false, true])
        expect(
          selectTools(q, tools, registry, { mode, untrustedInContext }).map(t => t.name)
        ).not.toContain('stock_scan_start');
  });
  it.each(ASKS)(
    'even if it is switched on, not in answer-only and not beside untrusted text: %s',
    q => {
      const offered = (mode: 'answer-only' | 'act', untrustedInContext: boolean) =>
        selectTools(q, every, registry, { mode, untrustedInContext }).map(t => t.name);
      expect(offered('act', false)).toContain('stock_scan_start'); // the question does match it
      expect(offered('answer-only', false)).not.toContain('stock_scan_start');
      expect(offered('act', true)).not.toContain('stock_scan_start');
    }
  );
  it.each(ASKS)('the answer says that nothing started and links the three screens: %s', q => {
    for (const locale of ['ar', 'en'] as const)
      for (const status of ['answered', 'limited', 'not_covered']) {
        const r = say(q, locale, { status });
        expect(r.status).toBe('answered');
        expect(JSON.stringify(r.segments)).not.toContain('is running');
        expect(r.segments[0]).toMatchObject({
          text: expect.stringContaining(
            locale === 'ar' ? 'ومفيش فحص اشتغل' : 'no check was started'
          ),
        });
        const paths = r.segments.flatMap(s => (s.kind === 'cap' ? [s.appPath] : []));
        expect(paths.sort()).toEqual([...registry.caps.get('inventory.scan-now')!.appPaths].sort());
      }
  });
  it.each([
    'how do I run a stock scan?',
    'ازاي اشغّل فحص المخزون؟',
    'what did the last stock scan find?',
    'فحص المخزون بيشتغل امتى؟',
    'how many rings are in stock now?',
    'change the stock of the ring to 5',
    'غيّر مخزون الخاتم لـ 5',
  ])('another question keeps its own answer: %s', q => {
    expect(JSON.stringify(say(q, 'en').segments)).not.toContain('no check was started');
    expect(JSON.stringify(say(q, 'en').segments)).not.toContain('inventory.scan-now');
  });
});

describe('a change that is off: the answer names the screen', () => {
  const reply = (status = 'answered', previews: unknown[] = []) => ({
    status,
    previews,
    segments: [{ kind: 'text', text: 'hm' }] as Segment[],
  });
  const note = (text: string, r = reply(), locale: 'ar' | 'en' = 'en') =>
    withOffChangeNote(r, text, locale, every, n => PROVEN_CHANGES.has(n), registry);

  it('links the screen, and replaces a "not covered" answer', () => {
    const r = note('change the announcement bar text', reply('not_covered'));
    expect(r.status).toBe('answered');
    expect(r.segments[0]).toMatchObject({ kind: 'text', text: expect.stringContaining('cannot') });
    expect(r.segments[1]).toMatchObject({ kind: 'cap', appPath: expect.stringMatching(/^\//) });
  });
  it('stays silent beside a card, for a question, and after a refusal', () => {
    for (const r of [
      note('change the announcement bar text', reply('answered', [{}])),
      note('how do I change the announcement bar text?'),
      note('change the announcement bar text', reply('refused')),
    ])
      expect(r.segments).toEqual([{ kind: 'text', text: 'hm' }]);
  });

  describe('a change that is on and one that is off match equally well', () => {
    // the same capability and description, so every question scores both the same; the names decide the order
    const twin = (name: string) => ({
      ...every.find(t => t.name === 'announcement_set')!,
      name,
    });
    const pair = (onName: string, offName: string, locale: 'ar' | 'en' = 'en', status?: string) =>
      withOffChangeNote(
        reply(status),
        'change the announcement bar text',
        locale,
        [twin(onName), twin(offName)],
        n => n === onName,
        registry
      );
    it.each([
      ['the one that is on comes first by name', 'aa', 'zz'],
      ['the one that is off comes first by name', 'zz', 'aa'],
    ])('%s: the screen is named, without claiming that it was meant', (_n, on, off) => {
      const r = pair(on, off);
      expect(r.segments.at(-2)).toMatchObject({ text: expect.stringMatching(/If you mean a/) });
      expect(r.segments.at(-1)).toMatchObject({ kind: 'cap', capabilityId: 'store.announcement' });
      expect(pair(on, off, 'ar').segments.at(-2)).toMatchObject({
        text: expect.stringMatching(/لو تقصد/),
      });
      expect(pair(on, off, 'en', 'not_covered')).toMatchObject({ status: 'answered' });
    });
    it('a clear best match keeps its own sentence', () => {
      expect(note('change the announcement bar text').segments.at(-2)).toMatchObject({
        text: expect.stringContaining('I cannot make this change'),
      });
    });
    it('stays silent while the assistant asks for a detail of the change that is on', () => {
      for (const text of ['Which code and how much off?', 'الكود إيه والخصم كام؟ ']) {
        const asking = { ...reply(), segments: [{ kind: 'text', text }] as Segment[] };
        expect(note('create a coupon', asking).segments).toEqual(asking.segments);
      }
      expect(note('create a coupon').segments.at(-1)).toMatchObject({ kind: 'cap' });
    });
  });
});
