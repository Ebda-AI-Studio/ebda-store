/** The Arabic AI sentence of the insights pages holds no English phrase, and names a segment the way the segments page does. */
import { describe, expect, it, vi } from 'vitest';
import ar from '../../apps/admin/src/i18n/messages/ar.json';
import en from '../../apps/admin/src/i18n/messages/en.json';

const h = vi.hoisted(() => ({
  prompt: '',
  reply: {} as unknown,
  segments: [] as string[],
  shop: 'Amelia Beauty',
}));
vi.mock('@ebda/database', () => ({
  prisma: {},
  currentStoreId: () => 's',
  runInStoreScope: (_s: string, fn: () => unknown) => fn(),
  withStore: async () => ({ aiNarrationEnabled: true, name: h.shop, currency: 'EGP' }),
}));
vi.mock('@api/lib/repo-factory', () => ({
  storeDb: async () => ({
    customerRfmSnapshot: {
      groupBy: async () =>
        h.segments.map(segment => ({
          segment,
          _count: { id: 4 },
          _sum: { monetaryFils: 1132000 },
        })),
      findMany: async () => [{ segment: 'at_risk', previousSegment: 'loyal' }],
    },
  }),
}));
vi.mock('@api/services/accounting/gemini-ai.service', () => ({
  callGemini: async ({ prompt }: { prompt: string }) => {
    h.prompt = prompt;
    return h.reply;
  },
}));
vi.mock('@api/lib/logger', () => ({ default: { warn: vi.fn() } }));

import { generateInsightNarration } from '@api/services/accounting/insights-narration.service';

const names = {
  ar: ar.insights.segments.segment as Record<string, string>,
  en: en.insights.segments.segment as Record<string, string>,
};
const arabicFor = async (reply: unknown) => {
  h.segments = Object.keys(names.en);
  h.reply = { en: 'x', ar: reply };
  return (await generateInsightNarration('11111111-1111-4111-8111-111111111111', 'segment'))?.ar;
};

describe('Arabic insights sentence', () => {
  it('gives the model the names of the segments page in both languages, never the raw key', async () => {
    await arabicFor('س');
    for (const key of Object.keys(names.en))
      expect(h.prompt).toContain(`"segment":"${names.en[key]}","segmentAr":"${names.ar[key]}"`);
    expect(h.prompt).toContain('"toAr":"في خطر"');
    expect(h.prompt).not.toMatch(/new_customer|at_risk/);
  });

  it('puts a name the model left in English into Arabic', async () => {
    expect(await arabicFor('شريحة New Customer في Amelia Beauty جابت 11,320 EGP.')).toBe(
      'شريحة جديد في Amelia Beauty جابت 11,320 جنيه.'
    );
  });

  it.each(['New Look', 'New Cairo Shop', 'Loyal', 'Lost & Found (Cairo)'])(
    "never translates the shop's own name: %s",
    async shop => {
      h.shop = shop;
      expect(await arabicFor(`شريحة New في ${shop} جابت 11,320 EGP، و${shop} كبر.`)).toBe(
        `شريحة جديد في ${shop} جابت 11,320 جنيه، و${shop} كبر.`
      );
      h.shop = 'Amelia Beauty';
    }
  );

  it('a short shop name inside another word is not the shop', async () => {
    h.shop = 'Lo';
    expect(await arabicFor('شريحة Loyal في Lo زادت')).toBe('شريحة مخلص في Lo زادت');
    h.shop = 'Amelia Beauty';
  });

  it('drops a sentence that still holds an English phrase, keeps the shop name and single marks like VIP', async () => {
    expect(await arabicFor('العملاء show strong growth الشهر ده')).toBe('');
    expect(await arabicFor(undefined)).toBe('');
    expect(await arabicFor('عملاء VIP في Amelia Beauty زادوا')).toBe(
      'عملاء VIP في Amelia Beauty زادوا'
    );
  });
});
