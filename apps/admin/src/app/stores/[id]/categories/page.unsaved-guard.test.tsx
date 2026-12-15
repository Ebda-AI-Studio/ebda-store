// @vitest-environment jsdom
/* eslint-disable @next/next/no-html-link-for-pages -- the guard intercepts plain anchors */
/**
 * The Add Category inline panel must be covered by the unsaved-changes guard (store#1223 gap): typed names are
 * protected on a link click and on closing the tab, an untouched panel never prompts, and a saved panel releases it.
 * Deleting the `useInlineFormGuard(...)` line in page.tsx makes the "typed names" tests fail (mutation check).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

const api = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
  apiDelete: vi.fn(),
}));
const requestConfirm = vi.hoisted(() => vi.fn());

vi.mock('next/navigation', () => ({ useParams: () => ({ id: 'store-1' }) }));
vi.mock('next-intl', () => ({ useLocale: () => 'en', useTranslations: () => (k: string) => k }));
// One stable `t`: the page's fetch callbacks depend on it, a fresh function per render loops forever.
const stableT = vi.hoisted(() => {
  const t = (k: string) => k;
  return Object.assign(t, { rich: (k: string) => k, has: () => true });
});
vi.mock('@/i18n/useT', () => ({ useT: () => stableT }));
vi.mock('@ebda/ui', async importOriginal => ({
  ...(await importOriginal<typeof import('@ebda/ui')>()),
  useToast: () => ({ addToast: vi.fn() }),
}));
vi.mock('@/hooks/useUndoToast', () => ({ useUndoToast: () => ({ undoableDelete: vi.fn() }) }));
vi.mock('@/hooks/useConfirm', () => ({ requestConfirm: (o: unknown) => requestConfirm(o) }));
vi.mock('../../../../lib/api', () => api);
vi.mock('../../../../components/AdminLayout', () => ({
  AdminLayout: ({ children, actions }: { children: ReactNode; actions?: ReactNode }) => (
    <div>
      {actions}
      {children}
      <a href="/stores/store-1/products">other page</a>
    </div>
  ),
}));
vi.mock('../../../../components/ImageUpload', () => ({ ImageUpload: () => null }));
vi.mock('../../../../components/SearchInput', () => ({ SearchInput: () => null }));
vi.mock('../../../../components/RowActions', () => ({ RowActions: () => null }));
vi.mock('../../../../components/SizeChartSelect', () => ({ SizeChartSelect: () => null }));
vi.mock('../../../../components/AITranslateMissingButton', () => ({
  AITranslateMissingButton: () => null,
}));
vi.mock('./CategorySuggestionPanel', () => ({ CategorySuggestionPanel: () => null }));
vi.mock('./CategoryTable', () => ({ CategoryTable: () => null }));

import StoreCategoriesPage from './page';

const flush = () => new Promise(r => setTimeout(r, 0));

describe('categories page: Add Category panel and the unsaved-changes guard', () => {
  let clicked: string[];
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn(); // jsdom has none
    requestConfirm.mockReset();
    api.apiGet.mockReset().mockResolvedValue({ data: { categories: [] }, error: null });
    api.apiPost.mockReset().mockResolvedValue({ data: {}, error: null });
    clicked = [];
    document.addEventListener('click', e => {
      if (e.defaultPrevented) return;
      const a = (e.target as Element).closest('a');
      if (a) {
        clicked.push(a.getAttribute('href') ?? '');
        e.preventDefault();
      }
    });
  });
  afterEach(() => cleanup());

  async function openPanel() {
    render(<StoreCategoriesPage />);
    await waitFor(() => expect(api.apiGet).toHaveBeenCalled());
    fireEvent.click(screen.getByText('addCategory'));
    return screen.findByPlaceholderText('nameEnglishPlaceholder');
  }

  it('asks before a link click drops typed names', async () => {
    requestConfirm.mockResolvedValue(false);
    const nameInput = await openPanel();
    fireEvent.change(nameInput, { target: { value: 'Shoes' } });
    fireEvent.click(screen.getByText('other page'));
    await flush();
    expect(requestConfirm).toHaveBeenCalledTimes(1);
    expect(clicked).toEqual([]);
  });

  it('intercepts closing the tab while names are typed', async () => {
    const nameInput = await openPanel();
    fireEvent.change(nameInput, { target: { value: 'Shoes' } });
    const ev = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
  });

  it('does not prompt for a panel that was opened and left untouched', async () => {
    await openPanel();
    const ev = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    fireEvent.click(screen.getByText('other page'));
    expect(requestConfirm).not.toHaveBeenCalled();
    expect(clicked).toEqual(['/stores/store-1/products']);
  });

  it('asks before the panel Close button discards typed names', async () => {
    requestConfirm.mockResolvedValue(false);
    const nameInput = await openPanel();
    fireEvent.change(nameInput, { target: { value: 'Shoes' } });
    fireEvent.click(screen.getByLabelText('close'));
    await flush();
    expect(requestConfirm).toHaveBeenCalledTimes(1);
    expect(screen.getByPlaceholderText('nameEnglishPlaceholder')).toBeTruthy();
  });

  it('releases the guard once the category is saved', async () => {
    const nameInput = await openPanel();
    fireEvent.change(nameInput, { target: { value: 'Shoes' } });
    fireEvent.change(screen.getByPlaceholderText('urlSlugPlaceholder'), {
      target: { value: 'shoes' },
    });
    fireEvent.click(screen.getByText('createCategory'));
    await waitFor(() => expect(api.apiPost).toHaveBeenCalled());
    await waitFor(() => {
      const ev = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(false);
    });
  });
});
