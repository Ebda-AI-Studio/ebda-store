// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import ar from '@/i18n/messages/ar.json';

vi.mock('next-intl', () => ({
  useLocale: () => 'ar',
  useTranslations: (namespace: string) => {
    const at = (key: string) =>
      `${namespace}.${key}`
        .split('.')
        .reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], ar);
    return Object.assign((key: string) => String(at(key) ?? key), {
      has: (key: string) => at(key) !== undefined,
    });
  },
}));

import { ReturnsTable } from './ReturnsTable';
import type { ReturnRecord } from './types';

afterEach(cleanup);

const show = (reason: string) =>
  render(
    <ReturnsTable
      returns={[
        {
          id: 'r1',
          returnNumber: 'RET-1',
          type: 'return',
          status: 'pending',
          reason,
          order: { orderNumber: 'ORD-1', total: 1000 },
          customer: null,
          items: [],
        } as unknown as ReturnRecord,
      ]}
      meta={{ page: 1, limit: 20, total: 1, totalPages: 1 }}
      isLoading={false}
      onSelect={vi.fn()}
      onApprove={vi.fn()}
      onReject={vi.fn()}
      onMarkReceived={vi.fn()}
      onComplete={vi.fn()}
      onPageChange={vi.fn()}
    />
  );

describe('the reason on the returns list', () => {
  it("a shop form's code is shown in Arabic, never as the code", () => {
    show('defective');
    expect(screen.getByText(/المنتج معيب أو تالف/)).toBeTruthy();
    expect(screen.queryByText(/defective/)).toBeNull();
  });
  it("a merchant's own words stay as written", () => {
    show('the box was open');
    expect(screen.getByText(/the box was open/)).toBeTruthy();
  });
});
