// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { SETUP_GUIDE_ITEMS, type SetupGuideState } from '@ebda/shared';

vi.mock('next-intl', () => {
  const t = (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key;
  return { useTranslations: () => t, useLocale: () => 'en' };
});
vi.mock('next/link', () => ({
  default: ({ href, children, ...r }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...r}>
      {children}
    </a>
  ),
}));
const params = vi.hoisted(() => ({ id: 'store-1' as string | undefined }));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: params.id }) }));
const apiGet = vi.fn();
vi.mock('../../lib/api', () => ({ apiGet: (...a: unknown[]) => apiGet(...a) }));

import { LaunchReadinessChip } from './LaunchReadinessChip';
import { launchProgress } from './launch-progress';

function guide(over: Partial<SetupGuideState> & { doneKeys?: string[] } = {}): SetupGuideState {
  const { doneKeys = [], ...rest } = over;
  const items = SETUP_GUIDE_ITEMS.map(d => ({
    key: d.key,
    done: doneKeys.includes(d.key),
    fromData: true,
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
    dismissed: false,
    paidOrders: 0,
    ...rest,
  };
}
const allRequired = SETUP_GUIDE_ITEMS.filter(d => !d.optional).map(d => d.key);

describe('launchProgress (same state as the setup card)', () => {
  it('counts REQUIRED steps only, with the card numbers', () => {
    const g = guide({ doneKeys: ['add_product', 'brand', 'domain'] });
    expect(launchProgress(g)).toEqual({ phase: 'steps', done: 2, total: 6 });
  });
  it('is done once every required step is done: there is no paid-orders phase', () => {
    for (const paidOrders of [0, 2, 4, undefined]) {
      expect(launchProgress(guide({ doneKeys: allRequired, paidOrders }))).toEqual({
        phase: 'done',
      });
    }
  });
});

beforeEach(() => {
  apiGet.mockReset();
  params.id = 'store-1';
});
afterEach(cleanup);

describe('<LaunchReadinessChip>', () => {
  it('shows "{done} of {total} steps" as one link to the setup card, no ring, no popover', async () => {
    apiGet.mockResolvedValue({ data: guide({ doneKeys: ['add_product'] }) });
    const { container } = render(<LaunchReadinessChip />);
    const chip = await screen.findByTestId('launch-chip');
    expect(chip.tagName).toBe('A');
    expect(chip.getAttribute('href')).toBe('/stores/store-1#setup-guide');
    expect(apiGet).toHaveBeenCalledWith('/api/v1/stores/store-1/setup-guide');
    expect(chip.textContent).toBe('stepsLabel {"done":1,"total":6}');
    expect(chip.querySelector('svg')).toBeNull();
    expect(chip.className).toContain('border');
    expect(chip.className).toContain('max-sm:hidden'); // the phone bar keeps its room for the title (browser test)
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(screen.queryByText(/dismiss|hide/i)).toBeNull();
  });
  it('never shows an orders goal: it disappears when the required steps are done', async () => {
    apiGet.mockResolvedValue({ data: guide({ doneKeys: allRequired, paidOrders: 2 }) });
    const { container } = render(<LaunchReadinessChip />);
    await waitFor(() => expect(apiGet).toHaveBeenCalled());
    await Promise.resolve();
    expect(container.innerHTML).toBe('');
    expect(container.textContent).not.toMatch(/order/i);
  });
  it('renders nothing without a store in the route or when the request fails', async () => {
    params.id = undefined;
    const a = render(<LaunchReadinessChip />);
    expect(apiGet).not.toHaveBeenCalled();
    expect(a.container.innerHTML).toBe('');
    cleanup();
    params.id = 'store-1';
    apiGet.mockResolvedValue({ data: null, error: 'x' });
    const b = render(<LaunchReadinessChip />);
    await waitFor(() => expect(apiGet).toHaveBeenCalled());
    expect(b.container.innerHTML).toBe('');
  });
});
