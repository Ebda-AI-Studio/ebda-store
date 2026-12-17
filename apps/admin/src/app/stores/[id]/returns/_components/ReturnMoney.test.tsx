// @vitest-environment jsdom
// The Returns list and drawer show the server's figure (`refund`), never the bookkeeping `refundAmount`, and name both places.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('next-intl', () => {
  const t = Object.assign(
    (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
    { has: () => true }
  );
  return { useTranslations: () => t, useLocale: () => 'en' };
});
vi.mock('../../../../../components/return-timeline/ReturnLifecycleTimeline', () => ({
  ReturnLifecycleTimeline: () => null,
}));

import { ReturnsTable } from './ReturnsTable';
import { ReturnDetailsDrawer } from './ReturnDetailsDrawer';
import type { ReturnRecord } from './types';

afterEach(cleanup);

const record = (status: string, refund: ReturnRecord['refund']) =>
  ({
    id: 'r1',
    returnNumber: 'RET-1',
    type: 'return',
    status,
    reason: 'size',
    refundAmount: 77700, // must never be shown
    refund,
    order: { orderNumber: 'ORD-1', total: 18000 },
    customer: null,
    items: [],
  }) as unknown as ReturnRecord;
const noop = vi.fn();
const actions = {
  onApprove: noop,
  onReject: noop,
  onCancel: noop,
  onMarkReceived: noop,
  onComplete: noop,
};

const show = (r: ReturnRecord) => {
  const list = render(
    <ReturnsTable
      returns={[r]}
      meta={{ page: 1, limit: 20, total: 1, totalPages: 1 }}
      isLoading={false}
      onSelect={noop}
      onPageChange={noop}
      {...actions}
    />
  ).container.textContent!;
  cleanup();
  render(<ReturnDetailsDrawer record={r} open storeId="s1" onClose={noop} {...actions} />);
  return { list, drawer: document.body.textContent! };
};

describe('the money of a return on the Returns screen', () => {
  it('a completed part-wallet return: the total, and both amounts', () => {
    const { list, drawer } = show(record('completed', { outside: 9000, wallet: 3000 }));
    for (const text of [list, drawer]) {
      expect(text).toMatch(/120/);
      expect(text).toMatch(/refundSplit.*30.*90/);
      expect(text).not.toMatch(/777/);
    }
    expect(drawer).not.toContain('refundExpected');
  });

  it('an open return says the amount is what is expected', () => {
    const { list, drawer } = show(record('pending', { outside: 10000, wallet: 0 }));
    expect(list).toMatch(/100/);
    expect(list).not.toContain('refundSplit');
    expect(drawer).toContain('refundExpected');
    expect(drawer).toContain('refundExpectedNote');
  });

  it('an amount that could not be read is a dash, not another figure', () => {
    show(record('completed', null));
    expect(screen.getByTestId('return-refund').textContent).toBe('-');
  });
});
