// @vitest-environment jsdom
/**
 * Register row 4204, the reads inside a form, a panel or a dialog: when one is refused (429) the screen says so with a retry. It
 * does not show an empty chooser, a switch that reads "off", a carrier that reads "not connected", or save a line without its size.
 * A settings form is not drawn with its defaults, so they cannot be saved over the shop's own. The lists themselves are in
 * list-load-failure.test.tsx; payment and affiliate settings have the same case in their own files.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import ar from '@/i18n/messages/ar.json';

const { apiGet, apiPost, nav, picked, nothing } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  // stable objects: the pages' fetch effects depend on them
  nav: {
    params: { id: 's1', productId: 'p1' },
    router: { push: () => {}, replace: () => {}, refresh: () => {} },
    search: new URLSearchParams(),
  },
  picked: {
    id: 'p1',
    name: 'Shirt',
    price: 10000,
    hasVariants: true,
    variantCount: 2,
    trackInventory: true,
    totalInventory: 5,
  },
  nothing: () => null,
}));

vi.mock('@/lib/api', async importActual => ({
  ...(await importActual<typeof import('@/lib/api')>()),
  apiGet,
  apiPost,
}));
vi.mock('next/navigation', () => ({
  useParams: () => nav.params,
  useRouter: () => nav.router,
  usePathname: () => '/stores/s1',
  useSearchParams: () => nav.search,
}));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('next/dynamic', () => ({ default: () => nothing }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { id: 'u1', role: 'store_admin' } }) }));
vi.mock('@/hooks/useRequireFeature', () => ({
  useRequireFeature: () => ({ enabled: true, isLoading: false, gate: null }),
}));
vi.mock('@/hooks/useFeatures', () => ({
  useFeatures: () => ({ isEnabled: () => true, isLoading: false }),
}));
vi.mock('@/hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('@/hooks/useInlineFormGuard', () => ({
  useInlineFormGuard: () => ({ markClean: () => {} }),
}));
vi.mock('@/hooks/useWholesalePending', () => ({ notifyWholesalePendingChanged: () => {} }));
vi.mock('@/components/AdminLayout', () => ({
  AdminLayout: ({ actions, children }: { actions?: ReactNode; children: ReactNode }) => (
    <div>
      {actions}
      {children}
    </div>
  ),
}));
vi.mock('@/components/SearchPicker', () => ({
  SearchPicker: ({
    onPick,
    placeholder,
  }: {
    onPick: (p: typeof picked) => void;
    placeholder: string;
  }) => (
    <button type="button" onClick={() => onPick(picked)}>
      {placeholder}
    </button>
  ),
}));
vi.mock('./shipping/_components/ShippingTabs', () => ({ ShippingTabs: nothing }));
vi.mock('./shipping-carriers/_components/CarrierConnectCard', () => ({
  CarrierConnectCard: () => <p>carrier card</p>,
}));
vi.mock('./shipping-carriers/_components/ManualCarrierCard', () => ({
  ManualCarrierCard: nothing,
}));
vi.mock('./tax/_components/TaxVerificationCard', () => ({ TaxVerificationCard: nothing }));
vi.mock('./tax/_components/TaxTimeZoneCard', () => ({ TaxTimeZoneCard: nothing }));
vi.mock('./categories/CategorySuggestionPanel', () => ({ CategorySuggestionPanel: nothing }));
vi.mock('@/components/ImageUpload', () => ({ ImageUpload: nothing }));

import { ToastProvider } from '@ebda/ui';
import { ChangeRequestsPanel } from '@/app/tax-verification/_components/ChangeRequestsPanel';
import { AiSweepResultsPanels } from './ai-tools/_components/AiSweepResultsPanels';
import { BundleItemPicker } from './bundles/_components/BundleItemPicker';
import { ScopePicker } from './_components/ScopePicker';
import CategoriesPage from './categories/page';
import { ReceiptTab } from './codes/_receipt/ReceiptTab';
import CheckoutDeliveryPage from './delivery/page';
import StoreDomainPage from './domain/page';
import LoyaltySettingsPage from './loyalty/page';
import MerchantKeysPage from './merchant-keys/page';
import NewOrderPage from './orders/new/page';
import { Product3dModelCard } from './products/[productId]/_components/Product3dModelCard';
import ShippingCarriersPage from './shipping-carriers/page';
import NewStockAdjustmentPage from './stock/adjustments/new/page';
import NewPurchaseOrderPage from './stock/purchase-orders/new/page';
import ReorderRulesPage from './stock/reorder/rules/page';
import TaxSettingsPage from './tax/page';
import WebhooksPage from './webhooks/page';
import WholesaleApplicationsPage from './wholesale-applications/page';

const RETRY = ar.components.errorState.defaultRetry;
const REFUSED = 'slow down';
const VARIANTS = {
  variants: [{ id: 'v1', title: 'Red', price: null, inventory: 3, sku: null, isActive: true }],
};

/** Every request answers from `answers` (first match), or with nothing; one that matches `refused.current` is refused. */
const refused: { current: RegExp | null; status: number } = { current: null, status: 429 };
function open(ui: ReactElement, refuse: RegExp, answers: Array<[RegExp, unknown]>) {
  refused.current = refuse;
  refused.status = 429;
  apiGet.mockImplementation(async (url: string) => {
    if (refused.current?.test(url))
      return {
        data: null,
        error: { status: refused.status, code: 'RATE_LIMITED', message: REFUSED },
      };
    return { data: answers.find(([re]) => re.test(url))?.[1] ?? null, error: null };
  });
  apiPost.mockResolvedValue({ data: null, error: null });
  return render(
    <NextIntlClientProvider locale="ar" messages={ar} timeZone="UTC">
      <ToastProvider>{ui}</ToastProvider>
    </NextIntlClientProvider>
  );
}

// A table draws its rows twice (desktop and phone), so the error and the retry may be there twice.
const sayRefused = async () =>
  expect((await screen.findAllByText(REFUSED)).length).toBeGreaterThan(0);
function retry() {
  refused.current = null;
  fireEvent.click(screen.getAllByRole('button', { name: RETRY })[0]);
}
const gone = () => waitFor(() => expect(screen.queryByText(REFUSED)).toBeNull());
async function choose(option: string, value: string) {
  const select = (await screen.findAllByRole('option', { name: option }))[0].closest('select');
  fireEvent.change(select as HTMLSelectElement, { target: { value } });
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  nav.search = new URLSearchParams();
});

describe('a refused read inside a form', () => {
  it.each([
    ['new order', <NewOrderPage key="o" />, ar.orders.new.productsSection.searchPlaceholder],
    [
      'bundle',
      <BundleItemPicker key="b" storeId="s1" value={[]} onChange={() => {}} />,
      ar.bundles.itemPicker.searchPlaceholder,
    ],
  ])('%s: the sizes of a product', async (_name, ui, search) => {
    open(ui, /\/products\/p1\/variants$/, [[/\/products\/p1\/variants$/, VARIANTS]]);
    fireEvent.click(await screen.findByRole('button', { name: search }));
    await sayRefused();
    expect(screen.queryByText(/Shirt/)).toBeNull();

    retry();
    expect(await screen.findByRole('button', { name: /Red/ })).toBeTruthy();
    await gone();
  });

  it('stock adjustment: a line whose sizes were not read is not saved', async () => {
    nav.search = new URLSearchParams('productId=p1&newQty=5');
    open(<NewStockAdjustmentPage />, /\/products\/p1$/, [
      [/\/products\/p1$/, { product: VARIANTS }],
      [/\/products\?/, { products: [{ id: 'p1', name: 'Shirt', sku: null, inventory: 5 }] }],
    ]);
    await sayRefused();
    fireEvent.click(screen.getByRole('button', { name: ar.stock.adjustments.new.submitDraft }));
    expect((await screen.findAllByRole('alert')).length).toBeGreaterThan(1);
    expect(apiPost).not.toHaveBeenCalled();

    retry();
    const sizes = await screen.findAllByLabelText(ar.stock.adjustments.new.selectVariant);
    expect(sizes.length).toBeGreaterThan(0);
  });

  it('stock adjustment: the product list', async () => {
    open(<NewStockAdjustmentPage />, /\/products\?/, [
      [/\/products\?/, { products: [{ id: 'p1', name: 'Shirt', sku: null, inventory: 5 }] }],
    ]);
    await sayRefused();
    retry();
    expect((await screen.findAllByRole('option', { name: 'Shirt' })).length).toBeGreaterThan(0);
    await gone();
  });

  it('purchase order: the sizes of a product', async () => {
    open(<NewPurchaseOrderPage />, /\/products\/p1\/variants$/, [
      [/\/suppliers\?/, [{ id: 'u1', name: 'Mill' }]],
      [/\/variants$/, VARIANTS],
      [/\/products\?/, { products: [{ ...picked, sku: null }] }],
    ]);
    await choose('Shirt', 'p1');
    await sayRefused();
    const empty = `— ${ar.stock.purchaseOrders.new.selectVariant} —`;
    expect(screen.queryAllByRole('option', { name: empty })).toHaveLength(0);

    retry();
    expect((await screen.findAllByRole('option', { name: 'Red' })).length).toBeGreaterThan(0);
    await gone();
  });

  it('reorder rule: unread sizes stop the save, so no rule is made for the whole product', async () => {
    open(<ReorderRulesPage />, /\/products\/p1\/variants$/, [
      [/\/reorder-rules$/, []],
      [/\/suppliers$/, []],
      [/\/variants$/, VARIANTS],
      [/\/products\?/, { products: [{ ...picked, sku: null }] }],
    ]);
    fireEvent.click(await screen.findByRole('button', { name: ar.stock.reorderRules.newButton }));
    await choose('Shirt', 'p1');
    await sayRefused();
    const save = () =>
      screen.getByRole<HTMLButtonElement>('button', { name: ar.common.save }).disabled;
    expect(save()).toBe(true);

    retry();
    expect(await screen.findByRole('option', { name: 'Red' })).toBeTruthy();
    expect(save()).toBe(false);
  });

  it('reorder rule: the suppliers', async () => {
    open(<ReorderRulesPage />, /\/suppliers$/, [
      [/\/reorder-rules$/, []],
      [/\/suppliers$/, [{ id: 'u1', name: 'Mill' }]],
      [/\/products\?/, { products: [] }],
    ]);
    fireEvent.click(await screen.findByRole('button', { name: ar.stock.reorderRules.newButton }));
    await sayRefused();
    retry();
    expect(await screen.findByRole('option', { name: 'Mill' })).toBeTruthy();
    await gone();
  });

  it('promotion scope: the categories', async () => {
    const picker = (
      <ScopePicker
        storeId="s1"
        kind="categories"
        value={[]}
        onChange={() => {}}
        label="Scope"
        searchPlaceholder="find a category"
        emptyHint="no category matches"
        removeLabel="remove"
      />
    );
    open(picker, /\/categories$/, [
      [/\/categories$/, { categories: [{ id: 'c1', name: 'Shoes' }] }],
    ]);
    await sayRefused();
    // Typing here answered "no category matches".
    expect(screen.queryByPlaceholderText('find a category')).toBeNull();
    retry();
    expect(await screen.findByRole('button', { name: 'Shoes' })).toBeTruthy();
    await gone();
  });

  it('wholesale approval: the groups', async () => {
    const row = {
      id: 'a1',
      businessName: 'Nile Traders',
      commercialRegNo: null,
      phone: '0100',
      notes: null,
      status: 'pending',
      decisionNote: null,
      createdAt: new Date().toISOString(),
      decidedAt: null,
      user: { email: 'buyer@example.com', firstName: 'A', lastName: 'B' },
    };
    const words = ar.wholesale.applications;
    open(<WholesaleApplicationsPage />, /\/customer-groups$/, [
      [/\/wholesale-applications\?/, { items: [row], nextCursor: null }],
      [
        /\/customer-groups$/,
        { groups: [{ id: 'g1', name: 'Gold', nameAr: null, isWholesale: true, isActive: true }] },
      ],
    ]);
    fireEvent.click(await screen.findByRole('button', { name: words.approve }));
    await sayRefused();
    expect(screen.queryByText(words.modal.noGroups)).toBeNull();

    retry();
    expect(await screen.findByRole('option', { name: 'Gold' })).toBeTruthy();
    // The dialog was open before the groups arrived: the first one is chosen, so approve works.
    const approve = screen.getAllByRole<HTMLButtonElement>('button', {
      name: words.modal.approveConfirm,
    });
    expect(approve[approve.length - 1].disabled).toBe(false);
  });
});

describe('a refused read inside a panel', () => {
  it('carriers: no "not connected" card', async () => {
    open(<ShippingCarriersPage />, /\/shipping-carriers\/configs$/, [
      [/\/configs$/, { configs: [] }],
    ]);
    await sayRefused();
    expect(screen.queryByText('carrier card')).toBeNull();
    retry();
    expect((await screen.findAllByText('carrier card')).length).toBeGreaterThan(0);
    await gone();
  });

  it('AI results: a panel does not load for ever', async () => {
    open(<AiSweepResultsPanels storeId="s1" />, /\/ai\/results\//, [
      [/\/tags$/, { products: { total: 4, filled: 2, fillRate: 0.5 }, totalTags: 9 }],
    ]);
    const title = ar.aiTools.sweepResults.panels.tags.title;
    fireEvent.click(await screen.findByRole('button', { name: title }));
    await sayRefused();
    retry();
    expect(await screen.findByText(ar.aiTools.sweepResults.totalTags)).toBeTruthy();
    await gone();
  });

  it('webhooks: the delivery log', async () => {
    const endpoint = {
      id: 'e1',
      url: 'https://example.com/hook',
      description: null,
      events: ['order.created'],
      includeCustomer: false,
      secretHint: 'abcd',
      active: true,
      disabledReason: null,
      consecutiveFailures: 0,
      lastSuccessAt: null,
    };
    open(<WebhooksPage />, /\/deliveries$/, [
      [/\/webhooks$/, { endpoints: [endpoint] }],
      [/\/deliveries$/, { deliveries: [] }],
    ]);
    fireEvent.click(await screen.findByRole('button', { name: ar.webhooks.actions.deliveries }));
    await sayRefused();
    expect(screen.queryByText(ar.webhooks.log.empty)).toBeNull();
    retry();
    expect(await screen.findByText(ar.webhooks.log.empty)).toBeTruthy();
    await gone();
  });

  it('developer keys: a write switch that was not read is not "off"', async () => {
    open(<MerchantKeysPage />, /\/write-switch$/, [
      [/\/write-switch$/, { enabled: true }],
      [/\/merchant-keys$/, { header: 'x', storeSlug: 's', availableScopes: [], keys: [] }],
    ]);
    await sayRefused();
    expect(screen.queryByText(ar.merchantKeys.writeSwitch.off)).toBeNull();
    retry();
    expect(await screen.findByText(ar.merchantKeys.writeSwitch.on)).toBeTruthy();
    await gone();
  });

  it('3D model: a model that was not read is not "no model yet"', async () => {
    open(<Product3dModelCard storeId="s1" productId="p1" />, /\/product-models\/p1$/, [
      [/\/product-models\/p1$/, { model: null, options: [] }],
    ]);
    await sayRefused();
    expect(screen.queryByLabelText(ar.products.model3d.chooseGlb)).toBeNull();
    retry();
    expect(await screen.findByLabelText(ar.products.model3d.chooseGlb)).toBeTruthy();
    await gone();
  });

  it('domain: "store not found" only when the server says so', async () => {
    open(<StoreDomainPage />, /\/stores\/s1$/, []);
    await sayRefused();
    expect(screen.queryByText(ar.domain.page.storeNotFound)).toBeNull();
    refused.status = 404;
    fireEvent.click(screen.getByRole('button', { name: RETRY }));
    expect(await screen.findByText(ar.domain.page.storeNotFound)).toBeTruthy();
  });

  it('VAT changes waiting for review: hidden only when none wait', async () => {
    const { container } = open(<ChangeRequestsPanel />, /\/change-requests$/, [
      [/\/change-requests$/, { requests: [] }],
    ]);
    await sayRefused();
    retry();
    await gone();
    expect(container.querySelector('section')).toBeNull();
  });
});

describe('settings that were not read are not drawn as the defaults', () => {
  const loyalty = ar.loyalty.page.tabs.settings;
  const tax = ar.tax.settings.title;
  it.each([
    ['loyalty program', <LoyaltySettingsPage key="l" />, /\/loyalty\/settings$/, loyalty],
    ['loyalty members', <LoyaltySettingsPage key="m" />, /\/loyalty\/members\?/, loyalty],
    ['tax switches', <TaxSettingsPage key="t" />, /\/tax\/settings$/, tax],
    ['tax rates', <TaxSettingsPage key="r" />, /\/tax\/rates\?/, tax],
    [
      'delivery',
      <CheckoutDeliveryPage key="d" />,
      /\/stores\/s1$/,
      ar.checkoutDelivery.page.noteSectionTitle,
    ],
    [
      'receipt barcode',
      <ReceiptTab key="b" storeId="s1" />,
      /\/stores\/s1$/,
      ar.receiptBarcode.title,
    ],
  ])('%s', async (_name, ui, refuse, form) => {
    open(ui, refuse, []);
    await sayRefused();
    expect(screen.queryAllByText(form)).toHaveLength(0);
    // The loyalty switch sits in the page head, outside the form.
    expect(screen.queryByRole('button', { name: ar.loyalty.page.disabled })).toBeNull();

    retry();
    expect((await screen.findAllByText(form)).length).toBeGreaterThan(0);
    await gone();
  });

  it('category count words: save waits until the saved words were read', async () => {
    open(<CategoriesPage />, /\/admin\/stores\/s1$/, [
      [/\/categories$/, { categories: [] }],
      [
        /\/admin\/stores\/s1$/,
        { store: { theme: { categoryCountUnit: { en: 'pcs', ar: 'حبة' } } } },
      ],
    ]);
    await sayRefused();
    const save = () =>
      screen.getByRole<HTMLButtonElement>('button', { name: ar.categories.page.saveLabelButton })
        .disabled;
    expect(save()).toBe(true);

    retry();
    expect(await screen.findByDisplayValue('pcs')).toBeTruthy();
    expect(save()).toBe(false);
    await gone();
  });
});
