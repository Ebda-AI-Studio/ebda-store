// @vitest-environment jsdom
/**
 * Guard for the class: a settings page whose load failed shows the error with "try again" and no form,
 * so its defaults can never be saved over the real settings.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import ar from '@/i18n/messages/ar.json';
import { apiGet, apiPut } from '../../../lib/api';

const lookup = (o: unknown, path: string) =>
  path.split('.').reduce<unknown>((a, k) => (a as Record<string, unknown>)?.[k], o) as string;
// A STABLE `t` per namespace: the pages' fetch effects depend on it.
const tCache = new Map<string, (k: string) => string>();
vi.mock('@/i18n/useT', () => ({
  useT: (ns: string) => {
    if (!tCache.has(ns)) tCache.set(ns, (k: string) => lookup(ar, `${ns}.${k}`) ?? `${ns}.${k}`);
    return tCache.get(ns)!;
  },
}));
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 's1' }),
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock('@ebda/ui', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock('../../../hooks/useFeatures', () => ({
  useFeatures: () => ({ isEnabled: () => true, isLoading: false }),
}));
vi.mock('../../../hooks/useRequireFeature', () => ({ useRequireFeature: () => ({ gate: null }) }));
vi.mock('../../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
// The bar offers Save only when `dirty`; the marker makes that visible wherever a page mounts the bar.
vi.mock('../../../components/StickySaveBar', () => ({
  StickySaveBar: ({ dirty }: { dirty: boolean }) => (dirty ? <div data-testid="save-bar" /> : null),
}));
vi.mock('../../../components/ColorField', () => ({ ColorField: () => null }));
vi.mock('../../../components/ImageUpload', () => ({ ImageUpload: () => null }));
vi.mock('../../../components/FeatureUpgradeGate', () => ({ FeatureUpgradeGate: () => null }));
vi.mock('./pwa/_components/AutoPopulateBanner', () => ({ AutoPopulateBanner: () => null }));
vi.mock('./pwa/_components/PwaBenefits', () => ({ PwaBenefits: () => null }));
vi.mock('./pwa/_components/PwaBranding', () => ({ PwaBranding: () => null }));
vi.mock('./pwa/_components/PwaIconUploader', () => ({ PwaIconUploader: () => null }));
vi.mock('./pwa/_components/PwaInstallBanner', () => ({ PwaInstallBanner: () => null }));
vi.mock('./pwa/_components/PwaIosSettings', () => ({ PwaIosSettings: () => null }));
vi.mock('./pwa/_components/PwaManifestPreview', () => ({ PwaManifestPreview: () => null }));
vi.mock('../../../lib/api', () => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
  unwrapObject: (value: unknown) => value,
}));

import AnnouncementPage from './announcement/page';
import FloatingWidgetPage from './floating-widget/page';
import LanguagePage from './language/page';
import PwaPage from './pwa/page';
import SeoPage from './seo/page';

const ok = () =>
  Promise.resolve({
    data: { store: { id: 's1', name: 'demo', settings: {} } },
    error: null,
  });
const failing = (ends: string) => (url: string) =>
  url.endsWith(ends)
    ? Promise.resolve({ data: null, error: { code: 'SERVER_ERROR', message: 'boom', status: 500 } })
    : ok();

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

// The language page is a group of radio buttons, not inputs.
const FIELDS = 'input, textarea, select, [role="radio"]';

describe('store settings pages: a failed load', () => {
  it.each([
    ['announcement', AnnouncementPage, '/announcement'],
    ['language', LanguagePage, '/stores/s1'],
    ['seo (its own read)', SeoPage, '/seo'],
    ['seo (the store read, which holds the social links)', SeoPage, '/stores/s1'],
    ['pwa', PwaPage, '/pwa/settings'],
    ['floating widget', FloatingWidgetPage, '/stores/s1'],
  ])('%s: error and retry, no form, then the form', async (_name, Page, ends) => {
    vi.mocked(apiGet).mockImplementation(failing(ends) as never);
    const { container } = render(<Page />);
    expect(await screen.findByText('boom')).toBeTruthy();
    expect(container.querySelector(FIELDS)).toBeNull();
    expect(screen.queryByTestId('save-bar')).toBeNull();
    expect(apiPut).not.toHaveBeenCalled();

    vi.mocked(apiGet).mockImplementation(ok as never);
    fireEvent.click(screen.getByText(ar.components.errorState.defaultRetry));
    await waitFor(() => expect(container.querySelector(FIELDS)).not.toBeNull());
    expect(screen.queryByText('boom')).toBeNull();
  });
});
