// @vitest-environment jsdom
/**
 * Dashboard setup card (SP5 task 2 + brief B3.1): "open the dashboard -> rows
 * render". The API owns `done` (derived from real store data); the UI must
 * render it faithfully, only offer manual ticks on items that allow them, and
 * persist hide/show through the API rather than the browser.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { SETUP_GUIDE_ITEMS, type SetupGuideState } from '@ebda/shared';

const { apiGet, apiPut } = vi.hoisted(() => ({ apiGet: vi.fn(), apiPut: vi.fn() }));
vi.mock('../../../../lib/api', () => ({ apiGet, apiPut }));
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    className,
  }: {
    href: string;
    children: React.ReactNode;
    className?: string;
  }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));
vi.mock('@/i18n/useT', () => {
  const useT = (ns?: string) => (key: string, vars?: Record<string, unknown>) =>
    `${ns ? `${ns}.` : ''}${key}${vars ? `:${JSON.stringify(vars)}` : ''}`;
  return { useT };
});

import { SetupGuideCard } from './SetupGuideCard';

function guide(done: string[], dismissed = false): SetupGuideState {
  const items = SETUP_GUIDE_ITEMS.map(d => ({
    key: d.key,
    done: done.includes(d.key),
    fromData: d.auto && done.includes(d.key) && d.key !== 'payment',
    optional: d.optional,
    manual: d.manual,
  }));
  const required = items.filter(i => !i.optional);
  return {
    items,
    doneCount: items.filter(i => i.done).length,
    totalCount: items.length,
    requiredDone: required.filter(i => i.done).length,
    requiredTotal: required.length,
    dismissed,
  };
}

const row = (key: string) => document.querySelector(`li[data-key="${key}"]`) as HTMLElement;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const gold = (root: ParentNode) =>
  Array.from(root.querySelectorAll('a,button')).filter(
    el =>
      /(^|\s)bg-primary(\s|$)/.test(el.className) && /text-primary-foreground/.test(el.className)
  );
const REQUIRED = ['add_product', 'brand', 'shipping', 'payment', 'test_order', 'share'];

describe('setup card', () => {
  it('renders every item with its API-derived state; the count is required steps only', async () => {
    apiGet.mockResolvedValue({ data: guide(['add_product', 'shipping']), error: null });
    render(<SetupGuideCard storeId="s1" storeUrl="https://shop.ebda.app" />);
    await screen.findByText('onboarding.setupGuide.items.add_product.title');
    expect(apiGet).toHaveBeenCalledWith('/api/v1/stores/s1/setup-guide');
    expect(document.querySelectorAll('li[data-key]')).toHaveLength(7);
    expect(row('add_product').dataset.done).toBe('true');
    expect(row('shipping').dataset.done).toBe('true');
    expect(row('brand').dataset.done).toBe('false');
    expect(screen.getByText('onboarding.setupGuide.progress:{"done":2,"total":6}')).toBeTruthy();
    const bar = screen.getByRole('progressbar');
    expect(bar.getAttribute('aria-valuenow')).toBe('2');
    expect(bar.getAttribute('aria-valuemax')).toBe('6');
    // one segment per required step; the optional domain row is not a segment
    expect(bar.querySelectorAll('[data-segment]')).toHaveLength(6);
    expect(bar.querySelectorAll('[data-segment="done"]')).toHaveLength(2);
    // The optional domain row says so; done rows are muted with no strike-through anywhere.
    expect(row('domain').textContent).toContain('onboarding.setupGuide.optional');
    expect(document.querySelector('.line-through')).toBeNull();
  });

  it('is the setup anchor, with ONE gold button: the first open required row is expanded', async () => {
    apiGet.mockResolvedValue({ data: guide(['add_product']), error: null });
    render(<SetupGuideCard storeId="s1" storeUrl="https://shop.ebda.app" />);
    await screen.findByText('onboarding.setupGuide.items.brand.title');
    expect(document.getElementById('setup-guide')).toBeTruthy();
    const section = document.getElementById('setup-guide') as HTMLElement;
    expect(gold(section)).toHaveLength(1);
    expect(row('brand').dataset.next).toBe('true');
    expect(row('brand').textContent).toContain('onboarding.setupGuide.items.brand.action');
    expect(document.querySelectorAll('li[data-next]')).toHaveLength(1);
    // the optional domain row is never the next step
    expect(row('domain').dataset.next).toBeUndefined();
  });

  it('links every row as a whole (done rows too); test order opens the storefront', async () => {
    apiGet.mockResolvedValue({ data: guide(['add_product']), error: null });
    render(<SetupGuideCard storeId="s1" storeUrl="https://shop.ebda.app" />);
    await screen.findByText('onboarding.setupGuide.items.brand.title');
    expect(row('brand').querySelector('a')?.getAttribute('href')).toBe('/stores/s1/branding');
    expect(row('shipping').querySelector('a')?.getAttribute('href')).toBe('/stores/s1/shipping');
    expect(row('add_product').querySelector('a')?.getAttribute('href')).toBe('/stores/s1/products');
    expect(row('test_order').querySelector('a')?.getAttribute('href')).toBe(
      'https://shop.ebda.app'
    );
  });

  it('offers manual ticks on every manual row at any time, never on data-derived items', async () => {
    apiGet.mockResolvedValue({ data: guide(['add_product']), error: null });
    render(<SetupGuideCard storeId="s1" storeUrl="https://shop.ebda.app" />);
    await screen.findByText('onboarding.setupGuide.items.brand.title');
    const mark = 'onboarding.setupGuide.markDone';
    expect(row('add_product').textContent).not.toContain(mark);
    expect(row('brand').textContent).not.toContain(mark);
    expect(row('shipping').textContent).not.toContain(mark);
    expect(row('test_order').textContent).not.toContain(mark);
    expect(row('payment').textContent).toContain(mark);
    expect(row('domain').textContent).toContain(mark);
  });

  it('ticks a manual item through the API and re-renders from the answer', async () => {
    const upToShipping = ['add_product', 'brand', 'shipping'];
    apiGet.mockResolvedValue({ data: guide(upToShipping), error: null });
    apiPut.mockResolvedValue({ data: guide([...upToShipping, 'payment']), error: null });
    render(<SetupGuideCard storeId="s1" storeUrl="https://shop.ebda.app" />);
    await screen.findByText('onboarding.setupGuide.items.payment.title');
    fireEvent.click(within(row('payment')).getByText('onboarding.setupGuide.markDone'));
    await waitFor(() =>
      expect(apiPut).toHaveBeenCalledWith('/api/v1/stores/s1/setup-guide/items/payment', {
        done: true,
      })
    );
    await waitFor(() => expect(row('payment').dataset.done).toBe('true'));
    // the done manual row now offers the undo
    expect(row('payment').textContent).toContain('onboarding.setupGuide.markUndone');
  });

  it('copying the store link marks "share" done only AFTER the clipboard write resolves', async () => {
    let resolve!: () => void;
    const writeText = vi.fn().mockReturnValue(new Promise<void>(r => (resolve = r)));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    apiGet.mockResolvedValue({ data: guide([]), error: null });
    apiPut.mockResolvedValue({ data: guide(['share']), error: null });
    render(<SetupGuideCard storeId="s1" storeUrl="https://shop.ebda.app" />);
    await screen.findByText('onboarding.setupGuide.items.share.title');
    fireEvent.click(row('share').querySelector('button') as HTMLButtonElement);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('https://shop.ebda.app'));
    expect(apiPut).not.toHaveBeenCalled();
    resolve();
    await waitFor(() =>
      expect(apiPut).toHaveBeenCalledWith('/api/v1/stores/s1/setup-guide/items/share', {
        done: true,
      })
    );
    // feedback appears even though the share row was collapsed (not the next step)
    expect((await screen.findAllByText('onboarding.setupGuide.copied')).length).toBeGreaterThan(0);
  });

  it('a blocked clipboard shows the link to copy by hand and does NOT mark share done', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    apiGet.mockResolvedValue({ data: guide([]), error: null });
    render(<SetupGuideCard storeId="s1" storeUrl="https://shop.ebda.app" />);
    await screen.findByText('onboarding.setupGuide.items.share.title');
    fireEvent.click(row('share').querySelector('button') as HTMLButtonElement);
    const alert = await screen.findByText('onboarding.setupGuide.copyFailed');
    expect(alert).toBeTruthy();
    expect((screen.getByDisplayValue('https://shop.ebda.app') as HTMLInputElement).readOnly).toBe(
      true
    );
    expect(screen.getByLabelText('onboarding.setupGuide.copyFieldLabel')).toBeTruthy();
    expect(apiPut).not.toHaveBeenCalled();
  });

  it('hides via the API (persisted) and can be shown again; reports visibility to the page', async () => {
    const seen: boolean[] = [];
    apiGet.mockResolvedValue({ data: guide([]), error: null });
    apiPut.mockResolvedValueOnce({ data: guide([], true), error: null });
    apiPut.mockResolvedValueOnce({ data: guide([], false), error: null });
    render(
      <SetupGuideCard
        storeId="s1"
        storeUrl="https://shop.ebda.app"
        onVisibleChange={v => seen.push(v)}
      />
    );
    fireEvent.click(await screen.findByText('onboarding.setupGuide.dismiss'));
    await waitFor(() =>
      expect(apiPut).toHaveBeenCalledWith('/api/v1/stores/s1/setup-guide/dismissed', {
        dismissed: true,
      })
    );
    fireEvent.click(await screen.findByText('onboarding.setupGuide.show'));
    await waitFor(() =>
      expect(apiPut).toHaveBeenLastCalledWith('/api/v1/stores/s1/setup-guide/dismissed', {
        dismissed: false,
      })
    );
    await screen.findByText('onboarding.setupGuide.title');
    expect(seen).toContain(true);
    expect(seen).toContain(false);
    expect(seen[seen.length - 1]).toBe(true);
  });

  it('with every required step done it shows one success row (no gold), then nothing once hidden', async () => {
    const seen: boolean[] = [];
    apiGet.mockResolvedValueOnce({ data: guide(REQUIRED), error: null });
    apiPut.mockResolvedValueOnce({ data: guide(REQUIRED, true), error: null });
    const { container } = render(
      <SetupGuideCard
        storeId="s1"
        storeUrl="https://shop.ebda.app"
        onVisibleChange={v => seen.push(v)}
      />
    );
    await screen.findByText('onboarding.setupGuide.successTitle');
    expect(screen.getByTestId('setup-guide-success')).toBeTruthy();
    expect(document.querySelectorAll('li[data-key]')).toHaveLength(0);
    expect(gold(container)).toHaveLength(0);
    expect(seen[seen.length - 1]).toBe(false);
    fireEvent.click(screen.getByText('onboarding.setupGuide.dismiss'));
    await waitFor(() => expect(container.textContent).toBe(''));
  });

  it('the card is the first block; the missing-delivery-rates warning follows it', async () => {
    apiGet.mockResolvedValue({ data: guide(['add_product']), error: null });
    const { container } = render(<SetupGuideCard storeId="s1" storeUrl="https://shop.ebda.app" />);
    await screen.findByTestId('shipping-missing-warning');
    expect(container.firstElementChild?.id).toBe('setup-guide');
    expect(container.lastElementChild?.getAttribute('data-testid')).toBe(
      'shipping-missing-warning'
    );
  });

  it('renders an error line on failure', async () => {
    apiGet.mockResolvedValueOnce({ data: null, error: { code: 'X', message: 'x', status: 500 } });
    render(<SetupGuideCard storeId="s1" storeUrl="https://shop.ebda.app" />);
    expect(await screen.findByRole('alert')).toBeTruthy();
  });

  it('the payment line names InstaPay only when InstaPay is on', async () => {
    apiGet.mockResolvedValue({ data: guide(['add_product']), error: null });
    const { unmount } = render(<SetupGuideCard storeId="s1" storeUrl="https://shop.ebda.app" />);
    await screen.findByText('onboarding.setupGuide.items.brand.title');
    expect(row('payment').textContent).toContain('onboarding.setupGuide.items.payment.desc');
    expect(row('payment').textContent).not.toContain('descInstapay');
    unmount();
    apiGet.mockResolvedValue({
      data: { ...guide(['add_product', 'payment']), instapayOn: true },
      error: null,
    });
    render(<SetupGuideCard storeId="s1" storeUrl="https://shop.ebda.app" />);
    await screen.findByText('onboarding.setupGuide.items.brand.title');
    expect(row('payment').textContent).toContain(
      'onboarding.setupGuide.items.payment.descInstapay'
    );
  });
});
