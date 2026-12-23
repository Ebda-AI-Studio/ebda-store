import { describe, expect, it } from 'vitest';
import { courierCashGivenBack, type CodCashPaymentRow } from '../src/do/cod-cash-given-back';

const cod = (status: string, amount = 2000, refunded_amount = 0): CodCashPaymentRow => ({
  provider: 'cod',
  status,
  amount,
  refunded_amount,
});
const card = (status: string, amount = 2000, refunded_amount = 0): CodCashPaymentRow => ({
  provider: 'paymob',
  status,
  amount,
  refunded_amount,
});

// every state the decision has, one row each: [name, input, given back?]
const CASES: Array<[string, Parameters<typeof courierCashGivenBack>[0], boolean]> = [
  [
    'COD completed, fully refunded by cash return',
    {
      paymentStatus: 'paid',
      payments: [cod('completed')],
      refunded: 2000,
      refundable: 0,
      collectedTotal: 2000,
    },
    true,
  ],
  [
    'COD payment itself refunded (recordManualRefund)',
    {
      paymentStatus: 'paid',
      payments: [cod('refunded', 2000, 2000)],
      refunded: 2000,
      refundable: 0,
      collectedTotal: 2000,
    },
    true,
  ],
  [
    'COD partially_refunded, rest refunded by store credit',
    {
      paymentStatus: 'paid',
      payments: [cod('partially_refunded', 2000, 500)],
      refunded: 2000,
      refundable: 0,
      collectedTotal: 2000,
    },
    true,
  ],
  [
    'COD still cod_pending (order never marked paid by cash)',
    {
      paymentStatus: 'paid',
      payments: [cod('cod_pending')],
      refunded: 2000,
      refundable: 0,
      collectedTotal: 2000,
    },
    false,
  ],
  [
    'COD cancelled / failed / expired rows count for nothing',
    {
      paymentStatus: 'paid',
      payments: [cod('cancelled'), cod('failed'), cod('expired')],
      refunded: 2000,
      refundable: 0,
      collectedTotal: 2000,
    },
    false,
  ],
  [
    'nothing refunded',
    {
      paymentStatus: 'paid',
      payments: [cod('completed')],
      refunded: 0,
      refundable: 2000,
      collectedTotal: 2000,
    },
    false,
  ],
  [
    'only part refunded',
    {
      paymentStatus: 'paid',
      payments: [cod('completed')],
      refunded: 500,
      refundable: 1500,
      collectedTotal: 2000,
    },
    false,
  ],
  [
    'prepaid card captured and refunded, COD row pending: courier cash is extra',
    {
      paymentStatus: 'paid',
      payments: [cod('cod_pending'), card('refunded', 2000, 2000)],
      refunded: 2000,
      refundable: 0,
      collectedTotal: 2000,
    },
    false,
  ],
  [
    'prepaid card captured + completed COD row: still two captures, ask',
    {
      paymentStatus: 'paid',
      payments: [cod('completed'), card('completed')],
      refunded: 2000,
      refundable: 0,
      collectedTotal: 2000,
    },
    false,
  ],
  [
    'card payment with refunded_amount > 0 only',
    {
      paymentStatus: 'paid',
      payments: [cod('completed'), card('pending', 2000, 100)],
      refunded: 2000,
      refundable: 0,
      collectedTotal: 2000,
    },
    false,
  ],
  [
    'bank transfer marked by hand and refunded: the courier cash is extra',
    {
      paymentStatus: 'paid',
      payments: [{ ...cod('refunded', 2000, 2000), method: 'bank_transfer' }],
      refunded: 2000,
      refundable: 0,
      collectedTotal: 2000,
    },
    false,
  ],
  [
    'cash marked by hand and refunded: it is the courier cash',
    {
      paymentStatus: 'paid',
      payments: [{ ...cod('refunded', 2000, 2000), method: 'cash' }],
      refunded: 2000,
      refundable: 0,
      collectedTotal: 2000,
    },
    true,
  ],
  [
    'uncaptured order, small wallet share given back',
    {
      paymentStatus: 'unpaid',
      payments: [cod('cod_pending', 1500)],
      refunded: 500,
      refundable: 0,
      collectedTotal: 1500,
    },
    false,
  ],
  [
    'uncaptured order, wallet share and the whole collected cash given back',
    {
      paymentStatus: 'unpaid',
      payments: [cod('cod_pending', 1500)],
      refunded: 2000,
      refundable: -1500,
      collectedTotal: 1500,
    },
    true,
  ],
  [
    'collected gross above the COD amount captured',
    {
      paymentStatus: 'paid',
      payments: [cod('completed', 1500)],
      refunded: 2000,
      refundable: 0,
      collectedTotal: 2000,
    },
    false,
  ],
  [
    'fee-only line (collected 0) on a fully refunded COD order',
    {
      paymentStatus: 'paid',
      payments: [cod('completed')],
      refunded: 2000,
      refundable: 0,
      collectedTotal: 0,
    },
    true,
  ],
  [
    'multi-line: each line under the COD amount, the sum above it',
    {
      paymentStatus: 'paid',
      payments: [cod('completed')],
      refunded: 2000,
      refundable: 0,
      collectedTotal: 2400,
    },
    false,
  ],
  [
    'multi-line: the sum is within the COD amount',
    {
      paymentStatus: 'paid',
      payments: [cod('completed')],
      refunded: 2000,
      refundable: 0,
      collectedTotal: 2000,
    },
    true,
  ],
];

describe('courierCashGivenBack', () => {
  it.each(CASES)('%s', (_name, input, expected) => {
    expect(courierCashGivenBack(input)).toBe(expected);
  });
});
