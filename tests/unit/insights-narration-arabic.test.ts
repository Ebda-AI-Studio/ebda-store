/** The Arabic AI sentence of the insights pages holds no English phrase, and names a segment the way the segments page does. */
import { describe, expect, it, vi } from 'vitest';
import ar from '../../apps/admin/src/i18n/messages/ar.json';
import en from '../../apps/admin/src/i18n/messages/en.json';

const h = vi.hoisted(() => ({ prompt: '', reply: {} as unknown }));
vi.mock('@ebda/database', () => ({
  prisma: {},
  currentStoreId: () => 's',
  runInStoreScope: (_s: string, fn: () => unknown) => fn(),
  withStore: async () => ({ aiNarrationEnabled: true, name: 'Amelia Beauty', currency: 'EGP' }),
}));
vi.mock('@api/lib/repo-factory', () => ({
  storeDb: async () => ({
    customerRfmSnapshot: {
      groupBy: async () => [
        { segment: 'new_customer', _count: { id: 4 }, _sum: { monetaryFils: 1132000 } },
      ],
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

import {
  SEGMENT_NAMES,
  arabicOnly,
  generateInsightNarration,
} from '@api/services/accounting/insights-narration.service';

const narrate = () => generateInsightNarration('11111111-1111-4111-8111-111111111111', 'segment');

describe('Arabic insights sentence', () => {
  it('uses the segment names of the segments page, in both languages', () => {
    for (const [key, name] of Object.entries(SEGMENT_NAMES)) {
      expect(name.ar).toBe((ar.insights.segments.segment as Record<string, string>)[key]);
      expect(name.en).toBe((en.insights.segments.segment as Record<string, string>)[key]);
    }
    expect(Object.keys(SEGMENT_NAMES).sort()).toEqual(
      Object.keys(en.insights.segments.segment).sort()
    );
  });

  it('gives the model the Arabic names, never the raw key', async () => {
    h.reply = { en: 'x', ar: 'س' };
    await narrate();
    expect(h.prompt).toContain('"segmentAr":"جديد"');
    expect(h.prompt).toContain('"toAr":"في خطر"');
    expect(h.prompt).not.toMatch(/new_customer|at_risk/);
  });

  it('puts a name the model left in English into Arabic', async () => {
    h.reply = {
      en: 'New customers brought 11,320 EGP.',
      ar: 'شريحة New Customer في Amelia Beauty جابت 11,320 EGP.',
    };
    expect((await narrate())?.ar).toBe('شريحة جديد في Amelia Beauty جابت 11,320 جنيه.');
  });

  it('drops a sentence that still holds an English phrase, keeps the shop name and single marks like VIP', () => {
    expect(arabicOnly('العملاء show strong growth الشهر ده', 'Amelia Beauty')).toBe('');
    expect(arabicOnly(undefined, 'Amelia Beauty')).toBe('');
    expect(arabicOnly('عملاء VIP في Amelia Beauty زادوا', 'Amelia Beauty')).toBe(
      'عملاء VIP في Amelia Beauty زادوا'
    );
  });
});
