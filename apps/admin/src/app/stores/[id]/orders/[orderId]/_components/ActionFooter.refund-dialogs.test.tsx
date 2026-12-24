// @vitest-environment jsdom
/**
 * The three refund dialogs (partial, through the provider, InstaPay record) are opened from buttons that live in the "..." menu
 * of the order action bar, and they are portalled to <body>. The menu closes on any mouse press outside itself, and a dialog
 * under <body> is outside it: closing the menu must never unmount a dialog that is open.
 *
 * Unlike ActionFooter.test.tsx this test mounts the REAL three buttons and drives a real press sequence (pointer down, mouse down,
 * pointer up, mouse up, click) into each dialog, up to the request the API mock receives.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ToastProvider } from '@ebda/ui';
import type { OrderDetail, OrderPaymentDetail } from './types';

vi.mock('next-intl', () => {
  const t = Object.assign((key: string) => key, {
    has: () => true,
    rich: (key: string) => key,
  });
  return { useTranslations: () => t, useLocale: () => 'en' };
});

const api = vi.hoisted(() => ({
  apiRequest: vi.fn(),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
}));
vi.mock('../../../../../../lib/api', () => api);
vi.mock('../../../../../../components/instapay/api', () => ({ postMultipart: vi.fn() }));

import { ActionFooter } from './ActionFooter';

const QUOTE = {
  orderId: 'order-1',
  orderNumber: 'ORD-1001',
  status: 'delivered',
  paymentStatus: 'paid',
  currency: 'EGP',
  customerId: 'c1',
  total: 12000,
  paid: 12000,
  refunded: 0,
  refundable: 12000,
  paymentProvider: 'cod',
  returnable: { ok: true },
  lines: [
    {
      orderItemId: 'li-1',
      productId: 'p1',
      name: 'Made-up lamp',
      unitPrice: 6000,
      quantity: 2,
      remaining: 2,
      trackInventory: false,
      bundleGroupId: null,
    },
  ],
  estimate: 6000,
  coversWholeOrder: false,
  canRefundToOriginal: false,
};

function payment(o: Partial<OrderPaymentDetail>): OrderPaymentDetail {
  return {
    id: 'pay-1',
    provider: 'paymob',
    status: 'completed',
    amount: 12000,
    createdAt: '2026-09-01T00:00:00.000Z',
    ...o,
  };
}

function order(o: Partial<OrderDetail>): OrderDetail {
  return {
    id: 'order-1',
    storeId: 'store-1',
    orderNumber: 'ORD-1001',
    subtotal: 12000,
    tax: 0,
    shipping: 0,
    discount: 0,
    total: 12000,
    currency: 'EGP',
    notes: null,
    customerNotes: null,
    shippingAddress: null,
    billingAddress: null,
    shippedAt: null,
    deliveredAt: null,
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    items: [],
    payments: [],
    status: 'confirmed',
    paymentStatus: 'paid',
    ...o,
  } as OrderDetail;
}

/** One full human press: what a mouse or a finger sends before `click`. */
function press(el: Element) {
  fireEvent.pointerDown(el);
  fireEvent.mouseDown(el);
  fireEvent.pointerUp(el);
  fireEvent.mouseUp(el);
  fireEvent.click(el);
}

function footer(o: OrderDetail, role: 'store_admin' | 'staff' = 'store_admin') {
  return (
    <ToastProvider>
      <ActionFooter
        order={o}
        storeId="store-1"
        isUpdating={false}
        canRefund
        userRole={role}
        onStatusChange={() => {}}
        onMarkPaid={() => {}}
        onPrintInvoice={() => {}}
        onPaymentRefreshed={() => {}}
      />
    </ToastProvider>
  );
}

const menu = () => screen.getByRole('menu', { hidden: true });
/** The partial refund button waits while the figure for the ticked lines is read; a press before that sends nothing. */
const ready = (el: () => HTMLElement) =>
  waitFor(() => expect(el().closest('button')!.disabled).toBe(false));

interface Scenario {
  name: string;
  order: OrderDetail;
  openButton: () => HTMLElement;
  /** type into / choose in the dialog; returns the element that was typed in */
  fill: () => HTMLElement;
  submit: () => HTMLElement;
  /** ticks the figure, where the dialog asks for it */
  confirm?: () => Promise<void>;
  endpoint: RegExp;
}

const scenarios: Scenario[] = [
  {
    name: 'partial refund',
    order: order({
      status: 'delivered',
      payments: [payment({ provider: 'cod', status: 'pending', amount: 12000 })],
    }),
    openButton: () => screen.getByText('button'),
    fill: () => {
      press(screen.getByLabelText(/Made-up lamp/));
      const reason = screen.getByLabelText('reasonLabel');
      press(reason);
      fireEvent.change(reason, { target: { value: 'customer changed mind' } });
      return reason;
    },
    submit: () => screen.getByText('confirm'),
    // cash handed back is ticked at its figure, which shows once the quote for the ticked line is in
    confirm: async () => press(await screen.findByTestId('refund-confirm')),
    endpoint: /\/partial-refund$/,
  },
  {
    name: 'refund through the provider',
    order: order({
      status: 'confirmed',
      payments: [payment({ provider: 'paymob', transactionId: 'tx-1' })],
    }),
    openButton: () => screen.getByTitle('buttonTooltip'),
    fill: () => {
      const reason = screen.getByLabelText('reasonLabel');
      press(reason);
      fireEvent.change(reason, { target: { value: 'duplicate charge' } });
      return reason;
    },
    submit: () => screen.getByText('refundNowButton'),
    endpoint: /\/refund-via-provider$/,
  },
  {
    name: 'InstaPay record',
    order: order({
      status: 'confirmed',
      payments: [payment({ provider: 'instapay', amount: 12000 })],
    }),
    openButton: () => screen.getByTestId('instapay-refund-button'),
    fill: () => {
      const ref = screen.getByLabelText('reference');
      press(ref);
      fireEvent.change(ref, { target: { value: '123456789012' } });
      const who = screen.getByLabelText('recipientName');
      press(who);
      fireEvent.change(who, { target: { value: 'Made Up Customer' } });
      return who;
    },
    submit: () => screen.getByText('submit'),
    endpoint: /\/instapay-refund$/,
  },
];

beforeEach(() => {
  api.apiGet.mockResolvedValue({ data: { quote: QUOTE }, error: null });
  api.apiRequest.mockResolvedValue({
    data: { refundAmount: 6000, refundId: 'r1', provider: 'paymob', status: 'ok' },
    error: null,
  });
  api.apiPost.mockResolvedValue({ data: { duplicate: false }, error: null });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const sent = (s: Scenario) =>
  [...api.apiRequest.mock.calls, ...api.apiPost.mock.calls].filter(c => s.endpoint.test(c[0]));

describe.each(scenarios)('$name dialog, opened from the real "..." menu', s => {
  async function openDialog() {
    const view = render(footer(s.order));
    fireEvent.click(screen.getByLabelText('more'));
    press(s.openButton());
    await screen.findByRole('dialog');
    return view;
  }

  it('survives a mouse press inside it, keeps what was typed, and submits once', async () => {
    await openDialog();
    // a real press inside the dialog (a node under <body>, outside the menu) closes the menu but not the dialog
    const typed = s.fill();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(document.body.contains(typed)).toBe(true);
    expect(menu().hasAttribute('hidden')).toBe(true);

    await s.confirm?.();
    await ready(s.submit);
    press(s.submit());
    await waitFor(() => expect(sent(s).length).toBe(1));
    // the refund request carries what was typed
    const [, init] = sent(s)[0];
    expect(String(init?.body ?? JSON.stringify(init))).toMatch(
      /customer changed mind|duplicate charge|123456789012/
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent(s).length).toBe(1);
  });

  it('keeps the dialog when the menu is closed by a press on the page or by the "..." button', async () => {
    await openDialog();
    press(document.body);
    expect(menu().hasAttribute('hidden')).toBe(true);
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('more'));
    fireEvent.click(screen.getByLabelText('more'));
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('closes on Escape and then opens again as a fresh dialog', async () => {
    await openDialog();
    s.fill();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByLabelText('more'));
    press(s.openButton());
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });

  it('keeps the dialog through a re-render and a press while a request is running', async () => {
    let finish: (v: unknown) => void = () => {};
    const pending = new Promise(r => (finish = r));
    api.apiRequest.mockReturnValue(pending);
    api.apiPost.mockReturnValue(pending);
    const view = await openDialog();
    s.fill();
    await s.confirm?.();
    await ready(s.submit);
    press(s.submit());
    await waitFor(() => expect(sent(s).length).toBe(1));
    press(document.body);
    view.rerender(footer({ ...s.order }));
    press(screen.getByRole('dialog'));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(sent(s).length).toBe(1);
    await act(async () => {
      finish({ data: { refundAmount: 6000, duplicate: false }, error: null });
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent(s).length).toBe(1);
  });
});

it('keeps the partial refund button off while the figure for the ticked lines is read', async () => {
  const s = scenarios[0];
  render(footer(s.order));
  fireEvent.click(screen.getByLabelText('more'));
  press(s.openButton());
  await screen.findByLabelText(/Made-up lamp/);
  let answer: (v: unknown) => void = () => {};
  api.apiGet.mockReturnValue(new Promise(r => (answer = r)));
  s.fill();
  const button = () => s.submit().closest('button')!;
  expect(button().disabled).toBe(true);
  press(s.submit());
  expect(sent(s).length).toBe(0);
  await act(async () => answer({ data: { quote: QUOTE }, error: null }));
  await s.confirm?.();
  await ready(s.submit);
});
