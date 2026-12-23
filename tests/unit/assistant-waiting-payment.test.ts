/**
 * "How many orders today?" said a bare 0 while the Orders list showed one: an unpaid online order is not a sale (the Analytics rule, kept),
 * so the reply itself names how many are waiting for payment in that period.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ orderFindMany: vi.fn() }));
vi.mock('@api/lib/repo-factory', () => ({
  storeDb: vi.fn(async () => ({ order: { findMany: h.orderFindMany } })),
  storeSmartLayer: vi.fn(),
  storeRepo: vi.fn(),
}));
vi.mock('@api/cf/bindings', () => ({ cfBindings: () => undefined }));
vi.mock('@api/lib/search/embedding-provider', () => ({ getEmbeddingProvider: () => null }));

import { guardAssistantAi } from '@api/smart-layer/ai-guard';
import { waitingForPayment } from '@api/smart-layer/merchant-read';
import { shapeAnalytics } from '@api/smart-layer/read-shape';

const S = '11111111-1111-4111-8111-111111111111';
const at = (provider: string, minute: number) => ({
  id: `${provider}-${minute}`,
  provider,
  createdAt: new Date(Date.UTC(2026, 11, 22, 8, minute)),
});

beforeEach(() => {
  h.orderFindMany.mockReset();
  h.orderFindMany.mockResolvedValue([
    { payments: [at('instapay', 0)] },
    // switched to cash after an online try: a sale, not waiting
    { payments: [at('instapay', 0), at('cod', 1)] },
    // a phone order with no payment row: a sale
    { payments: [] },
    // InstaPay started: Analytics leaves it out until the merchant confirms it
    { status: 'awaiting_payment_confirmation', payments: [at('instapay', 2)] },
  ]);
});

describe('orders waiting for online payment', () => {
  it('counts the unpaid online orders of the window, in the store only', async () => {
    const from = '2026-12-21T22:00:00.000Z';
    const to = '2026-12-22T21:59:59.999Z';
    expect(await waitingForPayment(S, from, to)).toBe(2);
    expect(h.orderFindMany.mock.calls[0]![0].where.status).toEqual({
      notIn: ['cancelled', 'refunded'],
    });
    expect(h.orderFindMany.mock.calls[0]![0].where).toMatchObject({
      storeId: S,
      deletedAt: null,
      paymentStatus: 'unpaid',
      createdAt: { gte: new Date(from), lte: new Date(to) },
    });
  });

  it('counts past one page, never a cut number stated as exact', async () => {
    const waiting = (i: number) => ({ id: `o${i}`, payments: [at('instapay', 0)] });
    h.orderFindMany.mockReset();
    h.orderFindMany
      .mockResolvedValueOnce(Array.from({ length: 500 }, (_, i) => waiting(i)))
      .mockResolvedValueOnce([waiting(500), waiting(501)]);
    expect(await waitingForPayment(S)).toBe(502);
    expect(h.orderFindMany.mock.calls[1]![0]).toMatchObject({ cursor: { id: 'o499' }, skip: 1 });
  });

  it('is kept by the analytics shape', () => {
    const out = shapeAnalytics(
      { stats: { totalOrders: 0 }, waitingForPayment: 1 },
      { from: null, to: null }
    );
    expect(out.waitingForPayment).toBe(1);
  });

  it('says nothing of an earlier period when the last one read has none waiting', async () => {
    const ai = {
      run: async () => ({
        choices: [{ message: { role: 'assistant', content: '0 orders today.' } }],
      }),
    };
    const read = (result: object) => ({
      role: 'tool',
      name: 'get_analytics',
      content: JSON.stringify(result),
    });
    const reply = (await guardAssistantAi(ai, undefined, undefined, 'en').run('m', {
      messages: [
        { role: 'user', content: 'q' },
        read({ stats: { totalOrders: 9 }, waitingForPayment: 3 }),
        read({ stats: { totalOrders: 0 } }),
      ],
    })) as { choices: Array<{ message: { content: string } }> };
    expect(reply.choices[0]!.message.content).not.toContain('waiting');
  });

  it.each([
    [
      'en',
      1,
      '1 order in this period is waiting for online payment or for you to confirm its InstaPay transfer, and is not counted.',
    ],
    [
      'en',
      3,
      '3 orders in this period are waiting for online payment or for you to confirm their InstaPay transfer, and are not counted.',
    ],
    [
      'ar',
      1,
      'فيه طلب واحد في الفترة دي مستني الدفع الأونلاين أو إنك تأكد تحويل إنستاباي، ومش محسوب.',
    ],
    [
      'ar',
      2,
      'فيه طلبين في الفترة دي مستنيين الدفع الأونلاين أو إنك تأكد تحويل إنستاباي، ومش محسوبين.',
    ],
    [
      'ar',
      3,
      'فيه 3 طلبات في الفترة دي مستنية الدفع الأونلاين أو إنك تأكد تحويل إنستاباي، ومش محسوبة.',
    ],
    [
      'ar',
      11,
      'فيه 11 طلب في الفترة دي مستني الدفع الأونلاين أو إنك تأكد تحويل إنستاباي، ومش محسوب.',
    ],
  ] as const)('%s: the reply names %i of them', async (locale, n, line) => {
    const said = locale === 'en' ? 'You have 0 orders today.' : 'عندك 0 طلبات النهارده.';
    const answer = async (result: object) => {
      const ai = {
        run: async () => ({ choices: [{ message: { role: 'assistant', content: said } }] }),
      };
      const reply = (await guardAssistantAi(ai, undefined, undefined, locale).run('m', {
        messages: [
          { role: 'user', content: 'q' },
          { role: 'tool', name: 'get_analytics', content: JSON.stringify(result) },
        ],
      })) as { choices: Array<{ message: { content: string } }> };
      return reply.choices[0]!.message.content;
    };
    expect(await answer({ stats: { totalOrders: 0 }, waitingForPayment: n })).toContain(line);
    expect(await answer({ stats: { totalOrders: 0 } })).not.toContain(line);
  });
});
