/**
 * Brief B3.1 + B3.2 (UI/UX M6 part 1): the setup card is the first dashboard block with the page's one gold button,
 * the top-bar chip shows steps only, and the sidebar fits all 9 nav items at 700px with no `info` colour.
 * The DOM-level proof (real components + real Tailwind at 1280x700 / 1512x726) is the Playwright harness named in the PR;
 * this file pins the budget arithmetic from the REAL class strings, the source order, and the copy table.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { navItemClasses } from '../../apps/admin/src/components/ui/tokens';
import { BUTTON_SIZES } from '../../apps/admin/src/components/ui/Button';
import {
  buildStoreAdminNav,
  type NavLabels,
} from '../../apps/admin/src/components/admin-layout/buildStoreAdminNav';
import ar from '../../apps/admin/src/i18n/messages/ar.json';
import en from '../../apps/admin/src/i18n/messages/en.json';

const ADMIN = join(__dirname, '../../apps/admin/src');
const read = (p: string) => readFileSync(join(ADMIN, p), 'utf8');
const SIDEBAR_FILES = [
  'components/admin-layout/SidebarHeader.tsx',
  'components/admin-layout/SidebarNav.tsx',
  'components/admin-layout/SidebarFooter.tsx',
];

/** Tailwind spacing/size class -> px (the classes the sidebar really uses). */
const px = (cls: string, prefix: string): number => {
  const m = new RegExp(`(?:^|\\s)(?:[a-z]+:)*${prefix}-(\\d+(?:\\.\\d+)?)(?=\\s|$|")`).exec(cls);
  if (!m) throw new Error(`no ${prefix}-* in: ${cls}`);
  return Number(m[1]) * 4;
};

describe('sidebar budget (B3.2): 9 nav items fit at 700px', () => {
  const header = px(
    read('components/admin-layout/SidebarHeader.tsx').match(
      /flex (h-14) shrink-0 items-center/
    )![0],
    'h'
  );
  const searchRow = 8 /* mt-2 */ + px(BUTTON_SIZES.md, 'h'); // 44 at every width (foundation v0.4.6)
  const itemH = px(navItemClasses({ kind: 'sidebar', active: false }), 'min-h');
  const nav = read('components/admin-layout/SidebarNav.tsx');
  const navPad = 2 * px(nav.match(/<nav className="([^"]+)"/)![1], 'py');
  const gap = px(nav.match(/<ul className="([^"]+)"/)![1].replace('space-y', 'h'), 'h');
  const footer =
    px(
      read('components/admin-layout/SidebarFooter.tsx').match(/relative (h-14) shrink-0/)![0],
      'h'
    ) + 1; // border-t

  it('uses the brief numbers', () => {
    expect([header, itemH, gap, footer]).toEqual([56, 44, 4, 57]);
    expect(searchRow).toBe(52);
  });
  // The item count comes from the REAL store nav config: a tenth item must fail this test, not silently scroll.
  const labels = new Proxy({}, { get: (_t, k) => String(k) }) as NavLabels;
  const count = buildStoreAdminNav('s1', labels).filter(i => !i.superAdminOnly).length;
  it('the real store nav has exactly 9 items', () => {
    expect(count).toBe(9);
  });
  it('totals at most the 700px viewport (and 726px), also with the super-admin 32px row', () => {
    const total = header + searchRow + navPad + count * itemH + (count - 1) * gap + footer;
    expect(total).toBeLessThanOrEqual(700);
    expect(total + 8 + 32).toBeLessThanOrEqual(700);
  });
  it('the nav keeps overflow-y-auto as the very-short-screen fallback', () => {
    expect(nav).toContain('overflow-y-auto');
  });
});

describe('sidebar colour (B3.2, X1): no info anywhere', () => {
  it.each(SIDEBAR_FILES)('%s has no info class and no gradient', file => {
    const src = read(file);
    expect(src).not.toMatch(/(?:bg|text|border|from|to|ring)-info/);
    expect(src).not.toMatch(/gradient/);
  });
  it('the role card, standalone contact button, focus-mode card and theme toggle left the sidebar chrome', () => {
    const footer = read('components/admin-layout/SidebarFooter.tsx');
    expect(footer).not.toContain('ContactEbdaButton');
    const header = read('components/admin-layout/SidebarHeader.tsx');
    expect(header).not.toMatch(/staffBadge|storeAdminHint|superAdminHint/);
  });
  it('the layout hands the footer the role and the search hint is direction-safe', () => {
    const layout = read('components/AdminLayout.tsx');
    expect(layout).toContain('<bdi dir="ltr"');
    expect(layout).toMatch(/<SidebarFooter[\s\S]*userRole=/);
  });
});

describe('dashboard order (B3.1)', () => {
  const page = read('app/stores/[id]/page.tsx');
  it('the setup card is the first body block, above NeedsAction and outside NextStepSlot', () => {
    const card = page.indexOf('<SetupGuideCard');
    expect(card).toBeGreaterThan(page.indexOf('<PlanLimitNotice'));
    expect(card).toBeLessThan(page.indexOf('<NeedsAction'));
    const slot = page.slice(page.indexOf('<NextStepSlot>'), page.indexOf('</NextStepSlot>'));
    expect(slot).not.toContain('SetupGuideCard');
  });
  it("the header's editor link is outline while the card is visible (one gold button)", () => {
    expect(page).toMatch(/variant: setupCardVisible \? 'outline' : 'default'/);
    expect(page).toContain('onVisibleChange={setSetupCardVisible}');
  });
});

type Row = [key: string, title: string, line: string, button: string];
const AR_ROWS: Row[] = [
  [
    'add_product',
    'ضيف أول منتج',
    'بصورة وسعر. جاي من شوبيفاي؟ استورد ملف المنتجات CSV من صفحة المنتجات؛ الصور بتفضل مربوطة بمتجرك القديم، فسيبه شغال لحد ما تضيفها هنا.',
    'ضيف منتج',
  ],
  ['brand', 'حط اللوجو واختار ألوانك', 'عشان متجرك يبان بتاعك.', 'افتح الشكل'],
  ['shipping', 'حدد أسعار التوصيل', 'لكل محافظة سعرها.', 'حدد الأسعار'],
  ['payment', 'اختار طرق الدفع', 'الدفع عند الاستلام شغّال. ضيف طرق الدفع التانية.', 'اختار'],
  ['domain', 'اربط دومين باسمك', 'اختياري. متجرك شغال على لينك ابدأ ستور.', 'اربط'],
  ['test_order', 'جرّب طلب بنفسك', 'اطلب من متجرك وشوف اللي العميل بيشوفه.', 'افتح المتجر'],
  ['share', 'ابعت لينك متجرك', 'على واتساب أو إنستجرام.', 'انسخ اللينك'],
];
const EN_ROWS: Row[] = [
  [
    'add_product',
    'Add your first product',
    'With a photo and a price. Moving from Shopify? Import its products CSV on the Products page; photos stay linked to your old shop, so keep it online until you add them here.',
    'Add product',
  ],
  ['brand', 'Add your logo and pick your colours', 'So the store looks like yours.', 'Open look'],
  ['shipping', 'Set delivery prices', 'Each governorate has its price.', 'Set prices'],
  [
    'payment',
    'Choose payment methods',
    'Cash on delivery is on. Add the other ways your customers pay.',
    'Choose',
  ],
  [
    'domain',
    'Connect your own domain',
    'Optional. Your store works on its Ebda Store link.',
    'Connect',
  ],
  [
    'test_order',
    'Place a test order',
    'Order from your store and see what a customer sees.',
    'Open store',
  ],
  ['share', 'Share your store link', 'On WhatsApp or Instagram.', 'Copy link'],
];

describe('copy table (B3.1), Arabic and English', () => {
  it.each([
    ['ar', ar, AR_ROWS, 'جهّز متجرك لأول طلب', '{done} من {total}', 'اخفي', 'اختياري'],
    [
      'en',
      en,
      EN_ROWS,
      'Get your store ready for its first order',
      '{done} of {total}',
      'Hide',
      'Optional',
    ],
  ] as const)('%s', (_l, msgs, rows, title, progress, dismiss, optional) => {
    const sg = (msgs as unknown as { onboarding: { setupGuide: Record<string, unknown> } })
      .onboarding.setupGuide;
    const items = sg.items as Record<
      string,
      { title: string; desc: string; descInstapay?: string; action: string }
    >;
    // The payment line names InstaPay only when it is on: that wording is its own key, the default line does not name it.
    expect(items.payment.descInstapay).toBe(
      _l === 'ar' ? 'الدفع عند الاستلام وإنستاباي.' : 'Cash on delivery and InstaPay.'
    );
    expect(items.payment.desc).not.toMatch(/InstaPay|إنستاباي/);
    expect(sg.title).toBe(title);
    expect(sg.progress).toBe(progress);
    expect(sg.dismiss).toBe(dismiss);
    expect(sg.optional).toBe(optional);
    for (const [key, t, line, button] of rows) {
      const { descInstapay: _unused, ...own } = items[key]!;
      expect(own, key).toEqual({ title: t, desc: line, action: button });
    }
  });
  it('the chip says only "{done} من {total} خطوات" / "{done} of {total} steps"', () => {
    expect(ar.launchChip.stepsLabel).toBe('{done} من {total} خطوات');
    expect(en.launchChip.stepsLabel).toBe('{done} of {total} steps');
    for (const m of [ar, en])
      expect(Object.keys(m.launchChip).sort()).toEqual(['openAria', 'stepsLabel']);
  });
  it('the account menu strings exist in both languages', () => {
    expect(ar.components.adminLayout.accountMenu).toMatchObject({
      security: 'الأمان والحساب',
      focus: 'وضع التركيز: الطلبات بس',
      themeLight: 'المظهر: فاتح',
      themeDark: 'المظهر: غامق',
      contact: 'كلّم ابدأ ستور',
      logout: 'خروج',
    });
    expect(Object.keys(en.components.adminLayout.accountMenu).sort()).toEqual(
      Object.keys(ar.components.adminLayout.accountMenu).sort()
    );
  });
});
