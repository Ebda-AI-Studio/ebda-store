// @vitest-environment jsdom
/** Rows 3266 / 3267: the Activation page shows, per shop, the confirmation middle value and the share delivered and paid. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

const api = vi.hoisted(() => ({ apiGet: vi.fn() }));
vi.mock('../../lib/api', () => ({ apiGet: api.apiGet }));
vi.mock('../../i18n/useT', () => ({
  useT: () => (k: string, v?: Record<string, unknown>) => (v ? `${k} ${JSON.stringify(v)}` : k),
}));
vi.mock('../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../components/RequireSuperAdmin', () => ({
  RequireSuperAdmin: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

import ActivationPage from './page';

const step = (s: string) => ({
  step: s,
  reached: false,
  secondsFromSignup: null,
  helpNeeded: false,
  helpKinds: [],
});
const row = (over: Record<string, unknown>) => ({
  storeId: 's1',
  name: 'Amelia',
  slug: 'amelia',
  status: 'active',
  firstOrderChannel: null,
  steps: [
    'store_created',
    'payment_methods',
    'went_live',
    'first_order',
    'first_fulfilled_order',
  ].map(step),
  lastFact: null,
  ...over,
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function serve(rows: unknown[]) {
  api.apiGet.mockImplementation(async (url: string) =>
    url.includes('/funnel')
      ? { data: { rows: [], stores: 0, truncated: false } }
      : { data: { available: true, rows, nextCursor: null } }
  );
}

describe('activation page figures', () => {
  it('shows the confirmation middle value and the delivered-and-paid percent per shop', async () => {
    serve([
      row({
        confirmMedianMinutes: 90,
        confirmedOrders: 3,
        deliveredPaidPercent: 25,
        matureOrders: 4,
      }),
    ]);
    render(<ActivationPage />);
    await waitFor(() => screen.getByTestId('activation-confirm'));
    expect(screen.getByTestId('activation-confirm').textContent).toContain('"n":90');
    expect(screen.getByTestId('activation-confirm').textContent).toContain('"n":3');
    expect(screen.getByTestId('activation-delivered-paid').textContent).toContain('25%');
    expect(screen.getByTestId('activation-delivered-paid').textContent).toContain('"n":4');
  });

  it('a shop with no figures yet shows a dash, never 0', async () => {
    serve([row({ confirmMedianMinutes: null, deliveredPaidPercent: null })]);
    render(<ActivationPage />);
    await waitFor(() => screen.getByTestId('activation-confirm'));
    expect(screen.getByTestId('activation-confirm').textContent).toBe('—');
    expect(screen.getByTestId('activation-delivered-paid').textContent).toBe('—');
  });
});
