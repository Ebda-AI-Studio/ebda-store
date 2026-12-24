/**
 * "Who is my best customer?" (register, live round 8, both languages): the answer states what that customer spent, but the customer list is an
 * untrusted read (names are shopper text), so the engine found no source for the amount, cut the sentence and the turn ended in "I could not
 * finish this answer". The sums the store's own read returned now back that sentence, and never a sentence about what we charge.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@api/lib/repo-factory', () => ({ storeDb: vi.fn(), storeSmartLayer: vi.fn() }));
vi.mock('@api/services/alerts.service', () => ({ sendAlert: vi.fn(async () => true) }));
vi.mock('@api/services/ai.service', () => ({ recordUsage: vi.fn(async () => undefined) }));
vi.mock('@api/lib/ai-quota', () => ({ assertAiQuota: vi.fn(async () => undefined) }));
vi.mock('@api/lib/store-ai-switch', () => ({ isStoreAiEnabled: vi.fn(async () => true) }));
vi.mock('@api/cf/bindings', () => ({ cfBindings: () => undefined }));
vi.mock('@api/lib/search/embedding-provider', () => ({ getEmbeddingProvider: () => null }));

import { checkBindingClaims, type TurnCtx } from '@ebda/shared/smart-layer';
import { storeAdapter } from '@api/smart-layer/adapter';
import { formatMoneyFields } from '@api/smart-layer/money';
import { loadStoreRegistry } from '@api/smart-layer/registry';

await loadStoreRegistry();

const S = '11111111-1111-4111-8111-111111111111';
const ctx = {
  storeId: S,
  userId: 'u1',
  role: 'store_admin',
  locale: 'en',
  now: Date.parse('2026-12-22T09:00:00Z'),
} as TurnCtx;
// what the all-time list says the customer spent; a period read (`from`) always says 5,230.50
let allTimeSpent = 523050;
// as callMerchantRead answers: stored piasters already written out ("5,230.50 EGP", money.ts)
const read = async (_ctx?: unknown, _tool?: unknown, args?: { from?: string }) =>
  formatMoneyFields(
    {
      customers: [
        {
          customerRef: 'GUEST:abc',
          name: 'Mona 98765 EGP',
          isGuest: true,
          orderCount: 4,
          // a count that no help figure holds
          itemCount: 7777,
          totalSpent: args?.from ? 523050 : allTimeSpent,
          lastOrderDate: '2026-12-20T10:00:00.000Z',
        },
      ],
      pagination: { total: 1 },
      summary: { customers: 1 },
    },
    'EGP'
  );

/** One turn: the customer list is read, the model writes `text`, and the engine's own claim check then sees what was shipped. */
const turn = async (text: string, question: string, locale: 'ar' | 'en', args: object = {}) => {
  const a = storeAdapter({
    storeId: S,
    locale,
    help: { kv: undefined, vectors: undefined, embed: undefined },
    ai: { run: async () => ({ choices: [{ message: { role: 'assistant', content: text } }] }) },
    tools: { read: read as never, plans: async () => [] },
  });
  // one read per entry: a turn may read the list twice
  for (const one of [args].flat())
    await a.tools().find(t => t.name === 'list_customers')!.read!(ctx, one as never);
  const reply = (await a.ai.run('m', { messages: [{ role: 'user', content: question }] })) as {
    choices: Array<{ message: { content: string } }>;
  };
  return checkBindingClaims(reply.choices[0]!.message.content, await a.bindingSources(ctx), [])
    .text;
};

describe.each([
  [
    'en',
    'Who is my best customer?',
    'Your best customer is Mona, who spent 5,230.50 EGP across 4 orders.',
    'The commission is 5230.5 EGP.',
    'What is the commission of my plan?',
  ],
  [
    'ar',
    'مين أكتر عميل اشترى مني؟',
    'أكتر عميل اشترى منك هو منى، دفع 5230.5 جنيه في 4 طلبات.',
    'العمولة 5230.5 جنيه.',
    'العمولة بتاعة الباقة كام؟',
  ],
] as const)('best customer (%s)', (locale, question, answer, fee, feeQuestion) => {
  it('ships what the customer spent', async () => {
    expect(await turn(answer, question, locale)).toBe(answer);
  });

  it('refuses a fee sentence backed only by a customer sum, whatever was asked', async () => {
    expect(await turn(`${answer} ${fee}`, question, locale)).not.toContain(fee);
    expect(await turn(fee, feeQuestion, locale)).not.toContain(fee);
  });

  it('refuses an amount the read did not return, also one written inside a name', async () => {
    const made = answer.replace(/5,?230\.50?/, '98765');
    expect(await turn(made, question, locale)).not.toContain('98765');
  });
});

// Charges carry no "fee" word the engine knows: a customer sum must not back them either.
describe.each([
  [
    'en',
    'Who is my best customer?',
    'Your best customer is Mona, who spent 5,230.50 EGP across 4 orders.',
    [
      'The Growth plan costs 5,230.50 EGP a month.',
      'The subscription costs 5,230.50 EGP.',
      'Shipping to Giza costs 5,230.50 EGP.',
      'Your renewal invoice of 5,230.50 EGP must be paid.',
      'The cancellation charge customers pay is 5,230.50 EGP.',
      'The minimum order for customers is 5,230.50 EGP.',
    ],
    'How much is the plan?',
  ],
  [
    'ar',
    'مين أكتر عميل اشترى مني؟',
    'أكتر عميل اشترى منك هو منى، دفع 5230.5 جنيه في 4 طلبات.',
    [
      'الاشتراك بـ 5230.5 جنيه في الشهر.',
      'مصاريف الشحن 5230.5 جنيه.',
      'التجديد هيتدفع 5230.5 جنيه.',
    ],
    'الباقة بكام؟',
  ],
] as const)('charges (%s)', (locale, question, answer, charges, planQuestion) => {
  it.each(charges)('refuses "%s", alone or beside the good sentence', async charge => {
    expect(await turn(`${answer} ${charge}`, question, locale)).not.toContain(charge);
    expect(await turn(charge, planQuestion, locale)).not.toContain(charge);
  });
});

// The same answer about a period names it ("this month"), and "month" is also how a charge is written: only a sum read for a period, in a
// sentence that names the customer, may stand beside those words.
describe.each([
  [
    'en',
    'Who is my best customer this month?',
    'Your best customer this month is Mona, who spent 5,230.50 EGP.',
    [
      'You paid 5,230.50 EGP this month.',
      'Customers pay 5,230.50 EGP a month.',
      'Each customer pays 5,230.50 EGP this month.',
      'The customer renews at 5,230.50 EGP this month.',
      'Mona renews at 5,230.50 EGP this month.',
    ],
  ],
  [
    'ar',
    'مين أحسن عميل الشهر ده؟',
    'أحسن عميل الشهر ده هو Mona، دفع 5230.5 جنيه.',
    [
      'دفعت 5230.5 جنيه الشهر ده.',
      'العميل بيدفع 5230.5 جنيه في الشهر.',
      'كل عميل هيدفع 5230.5 جنيه الشهر ده.',
      'تجديد Mona بـ 5230.5 جنيه الشهر ده.',
    ],
  ],
] as const)('best customer of a period (%s)', (locale, question, answer, charges) => {
  const period = { period: 'this_month' };
  it('ships the sentence that names the period', async () => {
    expect(await turn(answer, question, locale, period)).toBe(answer);
  });

  it.each(charges)('still refuses "%s"', async charge => {
    expect(await turn(charge, question, locale, period)).not.toContain(charge);
  });

  it('a sum of one period never ships under the name of another', async () => {
    const other = answer.replace('this month', 'last month').replace('الشهر ده', 'الشهر اللي فات');
    expect(await turn(other, question, locale, period)).not.toContain(other);
  });

  it('nor under a shorter period that was not read', async () => {
    const shorter =
      locale === 'en' ? 'Mona spent 5,230.50 EGP this week.' : 'Mona دفع 5230.5 جنيه النهارده.';
    expect(await turn(shorter, question, locale, [{}, period])).not.toContain(shorter);
  });

  it('an all-time sum read in the same turn never ships as this month', async () => {
    allTimeSpent = 999900;
    try {
      const allTime = answer.replace(/5,?230\.50?/, '9,999');
      const both = [{}, period];
      expect(await turn(allTime, question, locale, both)).not.toContain(allTime);
      expect(await turn(answer, question, locale, both)).toBe(answer);
    } finally {
      allTimeSpent = 523050;
    }
  });

  it('keeps refusing the period words when the list was read without a period', async () => {
    expect(await turn(answer, question, locale)).not.toContain(answer);
  });
});
