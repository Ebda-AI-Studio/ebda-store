// @vitest-environment jsdom
/** The error page offers to pay an order again only once the payment company said the first try failed. */
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// One router and one URL builder, as in the app: both are effect dependencies, and a new one each render restarts it.
const h = vi.hoisted(() => ({
  status: 'failed',
  router: { replace: () => {}, push: () => {} },
  storeUrl: (p: string) => p,
}));
vi.mock('@/lib/api', () => ({
  api: { verifyOrderPayment: async () => ({ success: true, data: { paymentStatus: h.status } }) },
}));
vi.mock('next/navigation', () => ({ useRouter: () => h.router }));
vi.mock('../../../components/StoreLink', () => ({
  default: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));
vi.mock('@ebda/ui', () => ({
  Button: ({ children }: { children: React.ReactNode }) => <button>{children}</button>,
}));
vi.mock('../../../components', () => ({
  MinimalChrome: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('../../../contexts/StoreContext', () => ({ useStoreUrl: () => h.storeUrl }));
vi.mock('../../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ t: (en: string) => en }),
}));
vi.mock('../_components/OrderToPay', () => ({
  OrderToPay: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('../_components/RetryPaymentButton', () => ({
  RetryPaymentButton: () => <button>Retry Payment</button>,
}));

import ErrorClient from './ErrorClient';

const show = async (status: string) => {
  h.status = status;
  render(<ErrorClient />);
  await act(async () => {
    await new Promise(r => setTimeout(r, 20));
  });
};

beforeEach(() => window.history.replaceState(null, '', '/checkout/error?orderId=o1'));
afterEach(cleanup);

describe('paying again from the error page', () => {
  it('is not offered while the payment is unanswered', async () => {
    await show('unpaid');
    expect(screen.queryByText('Retry Payment')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain("don't pay again");
  });

  it('is offered once the payment failed', async () => {
    await show('failed');
    expect(screen.getByText('Retry Payment')).toBeTruthy();
  });
});
