// @vitest-environment jsdom
/** Picks that failed to load are an error with "try again": no empty sections, and no Save that would erase them. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import ar from '@/i18n/messages/ar.json';
import { apiGet } from '../../../../../../lib/api';

const lookup = (o: unknown, path: string) =>
  path.split('.').reduce<unknown>((a, k) => (a as Record<string, unknown>)?.[k], o) as string;
const tCache = new Map<string, (k: string) => string>();
vi.mock('@/i18n/useT', () => ({
  useT: (ns: string) => {
    if (!tCache.has(ns)) tCache.set(ns, (k: string) => lookup(ar, `${ns}.${k}`) ?? `${ns}.${k}`);
    return tCache.get(ns)!;
  },
}));
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 's1', productId: 'p1' }),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('@ebda/ui', async original => ({
  ...(await original<typeof import('@ebda/ui')>()),
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../../../../../lib/auth', () => ({ useAuth: () => ({ isAuthenticated: true }) }));
vi.mock('../../../../../../components/AdminLayout', () => ({
  AdminLayout: ({
    children,
    actions,
  }: {
    children: React.ReactNode;
    actions?: React.ReactNode;
  }) => (
    <div>
      {actions}
      {children}
    </div>
  ),
}));
vi.mock('./_components/RelationSection', () => ({ RelationSection: () => <p>section</p> }));
vi.mock('./_components/AiSuggestionsPanel', () => ({ AiSuggestionsPanel: () => <p>ai-panel</p> }));
vi.mock('./_components/AutoRecommendationsSwitch', () => ({
  AutoRecommendationsSwitch: () => null,
}));
vi.mock('../../../../../../lib/api', () => ({ apiGet: vi.fn(), apiPut: vi.fn() }));

import ProductRecommendationsPage from './page';

const answer = (relations: unknown) =>
  vi
    .mocked(apiGet)
    .mockImplementation((async (url: string) =>
      url.endsWith('/relations') ? relations : { data: { name: 'P' }, error: null }) as never);

afterEach(cleanup);

describe('product recommendations: a failed request', () => {
  it('shows the error with a retry and blocks Save', async () => {
    answer({ data: null, error: { message: 'boom', status: 500 } });
    render(<ProductRecommendationsPage />);
    expect(await screen.findByText(ar.products.recommendations.errors.loadFailed)).toBeTruthy();
    expect(screen.queryByText('section')).toBeNull();
    // a "promote" here would be added to picks nobody sees, and lost on retry
    expect(screen.queryByText('ai-panel')).toBeNull();
    for (const b of screen.getAllByText(ar.products.recommendations.actions.save))
      expect(b.closest('button')!.disabled).toBe(true);

    answer({ data: { relations: [] }, error: null });
    fireEvent.click(screen.getByText(ar.components.errorState.defaultRetry));
    expect((await screen.findAllByText('section')).length).toBe(2);
    expect(screen.getByText('ai-panel')).toBeTruthy();
  });
});
