// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

vi.mock('@/i18n/useT', () => ({
  useT: () => (k: string, v?: Record<string, unknown>) => (v ? `${k}|${JSON.stringify(v)}` : k),
}));
vi.mock('@ebda/ui', () => ({
  cn: (...a: unknown[]) => a.filter(Boolean).join(' '),
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
vi.mock('next/link', () => ({
  default: ({ href, children, ...r }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...r}>
      {children}
    </a>
  ),
}));
vi.mock('../../../../lib/format', () => ({ formatPrice: (n: number) => `EGP ${n}` }));
vi.mock('../../../../lib/api', () => ({
  apiGet: vi.fn(async (url: string) =>
    url.includes('/top-products') ? { data: {}, error: null } : { data: null, error: 'unused' }
  ),
}));

import { useStorePulse } from '../_hooks/useStorePulse';
import { KpiRow, SalesHero, TopProductsCard, PeriodSwitch } from './StorePulse';

afterEach(cleanup);
const stats = {
  totalRevenue: 125000,
  totalOrders: 8,
  totalCustomers: 5,
  averageOrderValue: 15625,
  conversionRate: null,
  revenueChange: 25,
  ordersChange: -10,
  customersChange: 0,
  previousOrders: 20,
};
const noop = () => {};

describe('SalesHero', () => {
  it('loading renders a skeleton, never zero', () => {
    render(<SalesHero stats={null} sales={null} period="last_7" onRetry={noop} onShare={noop} />);
    expect(screen.getByTestId('hero-skeleton')).toBeTruthy();
    expect(screen.queryByText('EGP 0')).toBeNull();
  });
  it('error shows an alert with a retry that fires', () => {
    const retry = vi.fn();
    render(<SalesHero stats="error" sales={null} period="last_7" onRetry={retry} onShare={noop} />);
    expect(screen.getByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByText('retry'));
    expect(retry).toHaveBeenCalled();
  });
  it('shows revenue with an up delta and the plain-language sentence', () => {
    render(
      <SalesHero
        stats={stats}
        sales={[
          { date: '2026-11-01', revenue: 1, orders: 1 },
          { date: '2026-11-02', revenue: 2, orders: 1 },
        ]}
        period="last_7"
        onRetry={noop}
        onShare={noop}
      />
    );
    expect(screen.getByText('EGP 125000')).toBeTruthy();
    expect(screen.getByTestId('delta').getAttribute('data-tone')).toBe('up');
    expect(screen.getByText(/sentence\.up/)).toBeTruthy();
    expect(screen.getByRole('img')).toBeTruthy();
  });
  it('an empty period teaches the next step and offers the share action', () => {
    const share = vi.fn();
    render(
      <SalesHero
        stats={{ ...stats, totalRevenue: 0, totalOrders: 0, revenueChange: 0 }}
        sales={[]}
        period="today"
        onRetry={noop}
        onShare={share}
      />
    );
    expect(screen.getByTestId('hero-empty')).toBeTruthy();
    fireEvent.click(screen.getByText('emptyCta'));
    expect(share).toHaveBeenCalled();
  });
});

describe('KpiRow', () => {
  it('conversion on fewer than 30 visits shows the raw counts, never a percentage (UIUX F6)', () => {
    render(
      <KpiRow
        stats={{ ...stats, conversionRate: 15, conversionViews: 20 }}
        unpaid={null}
        period="last_7"
        storeId="s1"
      />
    );
    const text = screen.getByTestId('kpi-conversion').textContent ?? '';
    expect(text).toContain('3 of 20');
    expect(text).not.toContain('15%');
  });
  it('conversion on 30 or more visits shows the percentage', () => {
    render(
      <KpiRow
        stats={{ ...stats, conversionRate: 5, conversionViews: 200 }}
        unpaid={null}
        period="last_7"
        storeId="s1"
      />
    );
    expect(screen.getByTestId('kpi-conversion').textContent).toContain('5%');
  });
  it('unknown conversion is a labelled "not set", never a bare dash or 0%; unpaid links to the filtered orders', () => {
    render(
      <KpiRow stats={stats} unpaid={{ orders: 3, revenue: 9000 }} period="last_7" storeId="s1" />
    );
    expect(screen.getByTestId('kpi-conversion').textContent).toContain('notSet');
    expect(screen.getByTestId('kpi-conversion').textContent).not.toContain('—');
    expect(screen.getByTestId('kpi-conversion').textContent).not.toContain('0%');
    expect(screen.getByTestId('kpi-unpaid').getAttribute('href')).toBe(
      '/stores/s1/orders?status=waiting_payment&period=last_7'
    );
  });
  it('a failed unpaid read is a dash with a note, not zero', () => {
    render(<KpiRow stats={stats} unpaid="error" period="last_7" storeId="s1" />);
    expect(screen.getByTestId('kpi-unpaid').textContent).toContain('unpaidFailed');
  });
  it('stats error renders nothing (the hero owns the error)', () => {
    const { container } = render(
      <KpiRow stats="error" unpaid={null} period="last_7" storeId="s1" />
    );
    expect(container.firstChild).toBeNull();
  });
});

describe('TopProductsCard', () => {
  it('shows a retryable error when the dashboard response omits products', async () => {
    function Card() {
      const { pulse } = useStorePulse('s1', 'last_7');
      return <TopProductsCard products={pulse.topProducts} storeId="s1" onRetry={noop} />;
    }

    render(<Card />);
    expect((await screen.findByRole('alert')).textContent).toContain('topProductsFailed');
    expect(screen.queryByTestId('top-empty')).toBeNull();
  });

  it('lists products, empty state teaches, error retries', () => {
    const { rerender } = render(
      <TopProductsCard
        products={[{ id: 'p1', name: 'Ring', revenue: 500, quantity: 2 }]}
        storeId="s1"
        onRetry={noop}
      />
    );
    expect(screen.getByText('Ring')).toBeTruthy();
    rerender(<TopProductsCard products={[]} storeId="s1" onRetry={noop} />);
    expect(screen.getByTestId('top-empty')).toBeTruthy();
    rerender(<TopProductsCard products="error" storeId="s1" onRetry={noop} />);
    expect(screen.getByRole('alert')).toBeTruthy();
  });
});

describe('PeriodSwitch', () => {
  it('is a radiogroup and reports the picked period', () => {
    const onChange = vi.fn();
    render(<PeriodSwitch value="last_7" onChange={onChange} />);
    expect(screen.getAllByRole('radio')).toHaveLength(4);
    fireEvent.click(screen.getByText('period.this_month'));
    expect(onChange).toHaveBeenCalledWith('this_month');
  });
});

describe('small base (UIUX F6)', () => {
  it('3 orders after 1 reads in words, with no pill and no 2003%', () => {
    render(
      <>
        <SalesHero
          stats={{
            ...stats,
            totalOrders: 3,
            revenueChange: 2003,
            previousRevenue: 100,
            previousOrders: 1,
          }}
          sales={null}
          period="last_7"
          onRetry={noop}
          onShare={noop}
        />
        <KpiRow
          stats={{ ...stats, totalOrders: 3, ordersChange: 200, previousOrders: 1 }}
          unpaid={null}
          period="last_7"
          storeId="s1"
        />
      </>
    );
    expect(screen.queryAllByTestId('delta')).toHaveLength(0);
    expect(screen.getByText(/^sentence\.small\|/)).toBeTruthy();
    expect(screen.getByTestId('kpi-orders').textContent).toContain('ordersSmall');
    expect(document.body.textContent).not.toContain('2003');
  });
});

describe('small base when the API sent no previousOrders (register: «Up 200% from 15 orders» on a base of 5)', () => {
  it('derives the base from the orders change and shows words, not a percentage', () => {
    render(
      <>
        <SalesHero
          stats={{
            ...stats,
            totalOrders: 15,
            revenueChange: 200,
            ordersChange: 200,
            previousRevenue: 50000,
            previousOrders: undefined,
          }}
          sales={null}
          period="last_7"
          onRetry={noop}
          onShare={noop}
        />
        <KpiRow
          stats={{ ...stats, totalOrders: 15, ordersChange: 200, previousOrders: undefined }}
          unpaid={null}
          period="last_7"
          storeId="s1"
        />
      </>
    );
    expect(screen.queryAllByTestId('delta')).toHaveLength(0);
    expect(screen.getByText(/^sentence\.small\|/)).toBeTruthy();
    expect(document.body.textContent).not.toContain('200');
  });
});

describe('first sales (D1)', () => {
  it('shows a "new" pill and the first-sales sentence instead of "Up 100%"', () => {
    render(
      <SalesHero
        stats={{ ...stats, revenueChange: 100, previousRevenue: 0, previousOrders: 0 }}
        sales={null}
        period="last_7"
        onRetry={noop}
        onShare={noop}
      />
    );
    const pill = screen.getByTestId('delta');
    expect(pill.getAttribute('data-tone')).toBe('new');
    expect(pill.textContent).not.toContain('100%');
    expect(screen.getByText(/^sentence\.new\|/)).toBeTruthy();
  });
  it('shows no pill when neither period had sales on the orders KPI', () => {
    render(
      <KpiRow
        stats={{ ...stats, totalOrders: 0, ordersChange: 0, previousOrders: 0 }}
        unpaid={{ orders: 0, revenue: 0 }}
        period="last_7"
        storeId="s1"
      />
    );
    expect(screen.getByTestId('kpi-orders').querySelector('[data-testid="delta"]')).toBeNull();
  });
});
