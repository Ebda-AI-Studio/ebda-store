// @vitest-environment jsdom
/**
 * /content/<slug>: a page that does not exist says so and links back, instead of an empty editor or a loading mark that
 * never ends. The standard pages (including "returns") and a page just started with "Add a page" still open the editor.
 * The returns editor says in one line that the return window in the shipping settings alone decides requests.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

let slug = 'returns';
let search = '';
// the editor redirects to the list after a delete, so the mock has to expose useRouter like the real module does
const push = vi.fn();
vi.mock('next-intl', () => {
  const t = Object.assign((key: string) => key, { has: () => true });
  return { useTranslations: () => t, useLocale: () => 'en' };
});
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 's1', slug }),
  useSearchParams: () => new URLSearchParams(search),
  useRouter: () => ({ push }),
}));
vi.mock('next/link', () => ({
  default: (p: { href: string; children: React.ReactNode }) => <a href={p.href}>{p.children}</a>,
}));
vi.mock('@ebda/ui', async importOriginal => ({
  ...(await importOriginal<typeof import('@ebda/ui')>()),
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../../../../components/AdminLayout', () => ({
  AdminLayout: ({ actions, children }: { actions: React.ReactNode; children: React.ReactNode }) => (
    <div>
      {actions}
      {children}
    </div>
  ),
}));
vi.mock('../../../../../components/Toggle', () => ({ Toggle: () => null }));
vi.mock('../../../../../components/ImageUpload', () => ({ ImageUpload: () => null }));
const apiGet = vi.fn();
vi.mock('../../../../../lib/api', () => ({
  apiGet: (...a: unknown[]) => apiGet(...a),
  apiPut: vi.fn(),
}));

import ContentEditorPage from './page';

afterEach(() => {
  cleanup();
  apiGet.mockReset();
  slug = 'returns';
  search = '';
});

const notFound = { data: null, error: { code: 'NOT_FOUND', message: 'Page not found' } };

describe('content editor: a page that does not exist', () => {
  it('an unknown slug says so and links back to the list', async () => {
    slug = 'nope';
    apiGet.mockResolvedValue(notFound);
    render(<ContentEditorPage />);
    await waitFor(() => expect(screen.getByText('notFoundTitle')).toBeTruthy());
    const back = screen.getByText('notFoundBack').closest('a');
    expect(back?.getAttribute('href')).toBe('/stores/s1/content');
    expect(screen.queryByText('save')).toBeNull();
  });

  it('a page just started with "Add a page" still opens the editor', async () => {
    slug = 'our-story';
    search = 'new=1';
    apiGet.mockResolvedValue(notFound);
    render(<ContentEditorPage />);
    await waitFor(() => expect(screen.getAllByText('save').length).toBeGreaterThan(0));
    expect(screen.queryByText('notFoundTitle')).toBeNull();
  });

  it('the returns page opens the editor with a one-line note linking to the shipping settings', async () => {
    apiGet.mockResolvedValue(notFound);
    render(<ContentEditorPage />);
    await waitFor(() => expect(screen.getAllByText('save').length).toBeGreaterThan(0));
    expect(screen.queryByText('notFoundTitle')).toBeNull();
    const link = screen.getByText('returnsWindowLink').closest('a');
    expect(link?.getAttribute('href')).toBe('/stores/s1/shipping');
    expect(screen.getByText('returnsWindowNote')).toBeTruthy();
  });

  it('a failed load (not a missing page) is not called "does not exist"', async () => {
    slug = 'nope';
    apiGet.mockResolvedValue({ data: null, error: { code: 'SERVER_ERROR', message: 'x' } });
    render(<ContentEditorPage />);
    await waitFor(() => expect(screen.getByText('loadError')).toBeTruthy());
    expect(screen.queryByText('notFoundTitle')).toBeNull();
  });
});

describe('content editor: delete', () => {
  it('a page just started with "Add a page" has no row yet, so it offers no Delete', async () => {
    slug = 'our-story';
    search = 'new=1';
    apiGet.mockResolvedValue(notFound);
    render(<ContentEditorPage />);
    await waitFor(() => expect(screen.getAllByText('save').length).toBeGreaterThan(0));
    expect(screen.queryByText('deletePage')).toBeNull();
  });

  it('a saved custom page offers Delete', async () => {
    slug = 'our-story';
    apiGet.mockResolvedValue({
      data: { page: { slug, title: 'Our story', contentBlocks: [], contentBlocksAr: [] } },
      error: null,
    });
    render(<ContentEditorPage />);
    await waitFor(() => expect(screen.getByText('deletePage')).toBeTruthy());
  });
});
