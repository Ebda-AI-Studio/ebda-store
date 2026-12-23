// @vitest-environment jsdom
/**
 * Register row 4204: a rate-limited list said "nothing here yet" next to the error, or instead of it. Every store list below is
 * opened with its list request refused (429): the error and a retry show, the empty text does not; the retry then loads, and only
 * then does the empty text appear. Billing, campaign recipients, customers and the QR picker have the same case in their own files.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import ar from '@/i18n/messages/ar.json';

const { apiGet, role, nav, nothing } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  role: { current: 'store_admin' },
  // stable objects: the pages' fetch effects depend on them
  nav: {
    params: {
      id: 's1',
      affiliateId: 'a1',
      jobId: 'j1',
      categoryId: 'c1',
      statementId: 'b1',
      productId: 'p1',
    },
    router: { push: () => {}, replace: () => {} },
  },
  nothing: () => null,
}));

vi.mock('@/lib/api', async importActual => ({
  ...(await importActual<typeof import('@/lib/api')>()),
  apiGet,
  apiGetPage: apiGet,
}));
vi.mock('next/navigation', () => ({
  useParams: () => nav.params,
  useRouter: () => nav.router,
  usePathname: () => '/stores/s1',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { id: 'u1', role: role.current } }) }));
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
vi.mock('@/hooks/useCurrentStore', () => ({ useCurrentStore: () => ({ store: null }) }));
vi.mock('@/hooks/useWholesalePending', () => ({ notifyWholesalePendingChanged: () => {} }));
vi.mock('@/contexts/NotificationContext', () => ({
  useNotifications: () => ({ subscribeToStore: () => {}, unsubscribeFromStore: () => {} }),
  useUiRefresh: () => {},
}));
vi.mock('@/components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/components/DateRangePicker', () => ({ DateRangePicker: nothing }));
vi.mock('@/components/billing/PlanLimitNotice', () => ({ PlanLimitNotice: nothing }));
vi.mock('@/components/ai/AiUsageSummaryCard', () => ({ AiUsageSummaryCard: nothing }));
vi.mock('@/components/ai/AiSwitchCard', () => ({ AiSwitchCard: nothing }));
vi.mock('@/components/EnableOrderAlertsButton', () => ({ EnableOrderAlertsButton: nothing }));
vi.mock('@/components/ImageUpload', () => ({ ImageUpload: nothing }));
vi.mock('./categories/CategorySuggestionPanel', () => ({ CategorySuggestionPanel: nothing }));
vi.mock('./shipping/_components/ShippingTabs', () => ({ ShippingTabs: nothing }));
vi.mock('./shipping-carriers/_components/CarrierConnectCard', () => ({
  CarrierConnectCard: nothing,
}));
vi.mock('./shipping-carriers/_components/ManualCarrierCard', () => ({
  ManualCarrierCard: nothing,
}));
vi.mock('./ai-tools/_components/AiToolCard', () => ({ AiToolCard: nothing }));
vi.mock('./ai-tools/_components/GeoResultsPanel', () => ({ GeoResultsPanel: nothing }));
vi.mock('./ai-tools/_components/AiSweepResultsPanels', () => ({ AiSweepResultsPanels: nothing }));
vi.mock('./notifications/_components/EventConfigTable', () => ({ EventConfigTable: nothing }));
vi.mock('./notifications/_components/SmsChannelCard', () => ({ SmsChannelCard: nothing }));
vi.mock('./notifications/_components/PushChannelCard', () => ({ PushChannelCard: nothing }));
vi.mock('./notifications/_components/BroadcastComposerCard', () => ({
  BroadcastComposerCard: nothing,
}));

import { ToastProvider } from '@ebda/ui';
import AffiliateAuditTrailPage from './affiliates/[affiliateId]/audit-trail/page';
import AffiliateEventsPage from './affiliates/[affiliateId]/events/page';
import AiToolsPage from './ai-tools/page';
import { CatalogImportPanel } from './bulk/_components/CatalogImportPanel';
import CatalogImportReviewPage from './bulk/catalog-import/[jobId]/page';
import { LocationsTab } from './branding/_components/LocationsTab';
import CampaignsPage from './campaigns/page';
import CategoryOrderPage from './categories/[categoryId]/order/page';
import CategoriesPage from './categories/page';
import BankStatementPage from './finance/bank-reconciliation/[statementId]/page';
import LoyaltyTransactionsPage from './loyalty/transactions/page';
import CodReconciliationPage from './cod-reconciliation/page';
import ContentPage from './content/page';
import JournalPage from './finance/journal/page';
import NotificationsPage from './notifications/page';
import ShippingCarriersPage from './shipping-carriers/page';
import SizeChartsPage from './size-charts/page';
import StaffPage from './staff/page';
import WholesaleApplicationsPage from './wholesale-applications/page';
import AgentActivityPage from './agent-activity/page';
import StoreBrandingPage from './branding/page';
import MerchantKeysPage from './merchant-keys/page';
import { WebPushToggleCard } from './notifications/_components/WebPushToggleCard';
import ProductVariantsPage from './products/[productId]/variants/page';
import { TaxChangeRequest } from './tax/_components/TaxChangeRequest';
import WebhooksPage from './webhooks/page';

const RETRY = ar.components.errorState.defaultRetry;
const NO_COD = {
  summary: {
    shipments: 0,
    owed: 0,
    gross: 0,
    fees: 0,
    net: 0,
    outstanding: 0,
    over: 0,
    unmatchedGross: 0,
    unmatchedLines: 0,
    flaggedShipments: 0,
  },
  rows: [],
  total: 0,
  unmatched: [],
};

const LIMITS = {
  priceDropPercent: 20,
  couponPercent: 20,
  couponFixedMinor: 10000,
  windowHours: 24,
  productsPerHour: 50,
};
const NO_AGENT_ACTIVITY = {
  pending: [],
  changes: [],
  decided: [],
  settings: LIMITS,
  defaults: LIMITS,
  bounds: {
    priceDropPercent: [1, 90],
    couponPercent: [1, 90],
    couponFixedMinor: [100, 1000000],
    windowHours: [1, 72],
    productsPerHour: [1, 500],
  },
  currency: 'EGP',
};

interface Case {
  name: string;
  page: ReactElement;
  /** The list request; everything else the page asks for answers with nothing. */
  list: RegExp;
  none: unknown;
  empty: string;
  retry?: string;
  /** What the merchant reads when it is not the server's own sentence. */
  shown?: string;
  role?: string;
}

const CASES: Case[] = [
  {
    name: 'staff',
    page: <StaffPage />,
    list: /\/staff$/,
    none: { staff: [] },
    empty: ar.staff.empty.title,
  },
  {
    name: 'campaigns',
    page: <CampaignsPage />,
    list: /\/campaigns$/,
    none: { campaigns: [], nextCursor: null },
    empty: ar.campaigns.list.emptyTitle,
  },
  {
    name: 'wholesale applications',
    page: <WholesaleApplicationsPage />,
    list: /\/wholesale-applications(\?|$)/,
    none: { items: [], nextCursor: null },
    empty: ar.wholesale.applications.emptyTitle,
  },
  {
    name: 'size charts',
    page: <SizeChartsPage />,
    list: /\/size-charts$/,
    none: { sizeCharts: [] },
    empty: ar.sizeCharts.page.emptyTitle,
    shown: ar.sizeCharts.page.loadFailed,
  },
  {
    name: 'content pages',
    page: <ContentPage />,
    list: /\/pages$/,
    none: { pages: [] },
    empty: ar.content.list.customEmpty,
  },
  {
    name: 'journal',
    page: <JournalPage />,
    list: /\/finance\/journal\?/,
    none: [],
    empty: ar.finance.journal.noEntries,
    role: 'store_owner',
  },
  {
    name: 'shipments',
    page: <ShippingCarriersPage />,
    list: /\/shipments\?/,
    none: { shipments: [], meta: { total: 0 } },
    empty: ar.shipping.carriers.shipments.empty,
  },
  {
    name: 'cash on delivery',
    page: <CodReconciliationPage />,
    list: /\/cod-reconciliation\?/,
    none: NO_COD,
    empty: ar.codReconciliation.empty,
  },
  {
    name: 'AI runs',
    page: <AiToolsPage />,
    list: /\/ai\/bulk$/,
    none: { jobs: [] },
    empty: ar.aiTools.recentRuns.empty,
  },
  {
    name: 'notification log',
    page: <NotificationsPage />,
    list: /\/notifications\/logs\?/,
    none: { logs: [], total: 0 },
    empty: ar.notifications.log.empty,
  },
  {
    name: 'affiliate events',
    page: <AffiliateEventsPage />,
    list: /\/affiliates\/a1\/events$/,
    none: { events: [], affiliate: null },
    empty: ar.affiliates.noEventsYet,
    retry: ar.common.retry,
  },
  {
    name: 'affiliate audit trail',
    page: <AffiliateAuditTrailPage />,
    list: /\/affiliates\/a1\/audit-trail$/,
    none: { events: [] },
    empty: ar.affiliates.auditTrail.noEvents,
    retry: ar.common.retry,
  },
  {
    name: 'catalogue imports',
    page: <CatalogImportPanel storeId="s1" />,
    list: /\/catalog-import$/,
    none: {
      jobs: [],
      allowance: { monthlyLimit: 5, remainingMonth: 5, remainingToday: 5, enabled: true },
    },
    empty: ar.bulk.catalogImport.noJobs,
  },
  {
    name: 'catalogue import review',
    page: <CatalogImportReviewPage />,
    list: /\/catalog-import\/j1\/items\?/,
    none: { items: [], nextCursor: null },
    empty: ar.bulk.catalogImport.review.waiting,
  },
  {
    name: 'categories',
    page: <CategoriesPage />,
    list: /\/stores\/s1\/categories$/,
    none: { categories: [] },
    empty: ar.categories.table.empty,
  },
  {
    name: 'product order of a category',
    page: <CategoryOrderPage />,
    list: /\/categories\/c1\/products$/,
    none: { category: { id: 'c1', name: 'Shoes', nameAr: null }, products: [] },
    empty: ar.categories.productOrder.empty,
  },
  {
    name: 'branches',
    page: <LocationsTab storeId="s1" branding={{ theme: {} } as never} onChange={() => {}} />,
    list: /\/stores\/s1\/locations$/,
    none: { locations: [] },
    empty: ar.branding.locations.emptyTitle,
  },
  {
    name: 'points history',
    page: <LoyaltyTransactionsPage />,
    list: /\/loyalty\/transactions\?/,
    none: { transactions: [], meta: null },
    empty: ar.loyalty.transactions.noTransactions,
    shown: ar.loyalty.transactions.loadFailed,
  },
  {
    name: 'bank statement lines',
    page: <BankStatementPage />,
    list: /\/bank-statements\/b1\/transactions\?/,
    none: [],
    empty: ar.finance.bankRec.noTransactionsMatch,
  },
  {
    name: 'webhooks',
    page: <WebhooksPage />,
    list: /\/webhooks$/,
    none: { endpoints: [] },
    empty: ar.webhooks.empty.body,
  },
  {
    name: 'developer keys',
    page: <MerchantKeysPage />,
    list: /\/merchant-keys$/,
    none: { header: 'x', storeSlug: 's', availableScopes: [], keys: [] },
    empty: ar.merchantKeys.empty.body,
  },
  {
    name: 'agent activity',
    page: <AgentActivityPage />,
    list: /\/agent-activity$/,
    none: NO_AGENT_ACTIVITY,
    empty: ar.agentActivity.pending.empty,
  },
  {
    name: 'closed months',
    page: <JournalPage />,
    list: /\/finance\/period-lock$/,
    none: { through: null },
    empty: ar.finance.journal.lockNone,
  },
  {
    name: 'VAT change request',
    page: <TaxChangeRequest storeId="s1" />,
    list: /\/tax\/change-request$/,
    none: { request: null, lastRejection: null },
    empty: ar.taxVerification.change.open,
  },
  {
    name: 'browser notifications switch',
    page: <WebPushToggleCard storeId="s1" />,
    list: /\/stores\/s1$/,
    none: { store: { theme: {} } },
    empty: ar.notifications.webPush.hint,
  },
  {
    name: 'variants of a product (not "deleted")',
    page: <ProductVariantsPage />,
    list: /\/products\/p1\/variants$/,
    none: null,
    empty: ar.products.variants.backToProducts,
  },
  {
    name: 'branding (not "store not found")',
    page: <StoreBrandingPage />,
    list: /\/stores\/s1$/,
    none: { store: null },
    empty: ar.branding.messages.notFound,
  },
];

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  role.current = 'store_admin';
});

describe('a store list whose request was refused', () => {
  it.each(CASES)('$name: the error and a retry, not the empty text', async c => {
    role.current = c.role ?? 'store_admin';
    let refused = true;
    apiGet.mockImplementation(async (url: string) => {
      if (!c.list.test(url)) return { data: null, meta: null, error: null };
      return refused
        ? {
            data: null,
            meta: null,
            error: { status: 429, code: 'RATE_LIMITED', message: 'slow down' },
          }
        : { data: c.none, meta: null, error: null };
    });
    render(
      <NextIntlClientProvider locale="ar" messages={ar} timeZone="UTC">
        <ToastProvider>{c.page}</ToastProvider>
      </NextIntlClientProvider>
    );
    const shown = c.shown ?? 'slow down';
    expect(await screen.findByText(shown)).toBeTruthy();
    expect(screen.queryByText(c.empty)).toBeNull();

    refused = false;
    fireEvent.click(screen.getByRole('button', { name: c.retry ?? RETRY }));
    expect(await screen.findByText(c.empty)).toBeTruthy();
    expect(screen.queryByText(shown)).toBeNull();
  });
});
