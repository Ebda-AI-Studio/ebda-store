/**
 * Screens this shop does not have: the ones the admin hides from it (a tab keyed to a feature that is off, the gold tab of a shop that sells no
 * gold: admin-layout/hubs.ts, guarded by assistant-deferred-screens.test.ts) and a section built but not open yet (the tax e-receipt connection,
 * PAPERS-DEFER-1). The assistant never names or links one: `show_me_where` leaves it out, and `namesHidden` drops the sentence that does.
 * This is not plan gating: a paid feature the shop can upgrade to, whose screen it can open, is still named.
 */
import {
  foldArabic,
  type RegistryView,
  type ToolSpec,
  type TurnCtx,
} from '@ebda/shared/smart-layer';
import { storeDb } from '../lib/repo-factory';
import { featureService } from '../services/feature.service';
import { loadSettings } from '../services/gold-rate/gate';
import { readTools, type ToolDeps } from './tools/read.tools';

type Shown = (storeId: string) => Promise<boolean>;
const feature =
  (key: Parameters<typeof featureService.isFeatureEnabled>[1]): Shown =>
  id =>
    featureService.isFeatureEnabled(id, key);

/** Whole screens, by the path a capability lists. */
// pq-allow(unused-export): test seam, imported by tests/unit/assistant-deferred-screens.test.ts
export const HIDDEN_SCREENS: ReadonlyArray<{ screen: string; shown: Shown }> = [
  { screen: '/stores/[id]/wallet', shown: feature('customer_wallet') },
  {
    screen: '/stores/[id]/gold-rates',
    // the admin's own rule (useStoreHasGold): the gold switch is on, or a gold-priced product exists
    shown: async id => {
      const db = await storeDb(id);
      if ((await loadSettings(db as unknown as Parameters<typeof loadSettings>[0], id)).enabled)
        return true;
      return (
        (await db.product.count({
          where: { storeId: id, pricingMode: 'gold_rate', deletedAt: null },
        })) > 0
      );
    },
  },
];
/** A section of a screen the shop does have, so it is matched by its capability and the words a model uses for it. */
const DEFERRED: ReadonlyArray<{ capability: string; shown: Shown; words: string[] }> = [
  {
    capability: 'order.eta-receipts',
    shown: feature('eta_ereceipt'),
    words: [
      'e-receipt',
      'ereceipt',
      'الإيصال الإلكتروني',
      'الإيصالات الإلكترونية',
      'إيصال إلكتروني',
      'إيصالات إلكترونية',
    ],
  },
];
const SCREEN_TOOL = 'show_me_where';

export type Hidden = { caps: Set<string>; words: string[] };

export async function hiddenScreens(storeId: string, registry: RegistryView): Promise<Hidden> {
  const hidden: Hidden = { caps: new Set(), words: [] };
  // a flag that cannot be read keeps the screen hidden
  const off = async (shown: Shown) => !(await shown(storeId).catch(() => false));
  const hide = (id: string, words: string[] = []) => {
    const cap = registry.caps.get(id);
    if (!cap) return;
    hidden.caps.add(id);
    hidden.words.push(cap.title.en, cap.title.ar, ...words);
  };
  for (const s of HIDDEN_SCREENS) {
    const ids = [...registry.caps]
      .filter(([, c]) => c.appPaths.length && c.appPaths.every(p => p === s.screen))
      .map(([id]) => id);
    if (ids.length && (await off(s.shown))) ids.forEach(id => hide(id));
  }
  for (const d of DEFERRED) if (await off(d.shown)) hide(d.capability, d.words);
  return hidden;
}

const plain = (s: string) => foldArabic(s).toLowerCase();
const SCREEN_WORD = /\b(?:screen|page|tab|section|menu)\b|شاشه|صفحه|تبويب|قسم/;
const DENIED = /\b(?:not|no|never|cannot)\b|n't\b|(?:^|\s)(?:مش|مفيش|ما|لا|لسه)(?=\s)/;

/** The sentence links a hidden screen, or places a hidden thing on a screen. Saying that the shop does not have it is left alone. */
export function namesHidden(sentence: string, hidden: Hidden): boolean {
  const chips = [...sentence.matchAll(/\[\[cap:([^\]\s]+)\]\]/g)].map(m => m[1]!);
  if (chips.some(id => hidden.caps.has(id))) return true;
  const s = plain(sentence);
  return (
    (chips.length > 0 || SCREEN_WORD.test(s)) &&
    !DENIED.test(s) &&
    hidden.words.some(w => s.includes(plain(w)))
  );
}

export function openReadTools(deps: ToolDeps): ToolSpec[] {
  return readTools(deps).map(tool => {
    if (tool.name !== SCREEN_TOOL) return tool;
    return {
      ...tool,
      read: async (ctx: TurnCtx, args: unknown) => {
        const caps = new Map(deps.registry.caps);
        for (const id of (await hiddenScreens(ctx.storeId, deps.registry)).caps) caps.delete(id);
        // left out BEFORE the tool ranks and cuts its list, so a hidden screen does not cost the merchant one of the answers
        const open = readTools({ ...deps, registry: { ...deps.registry, caps } });
        return open.find(t => t.name === SCREEN_TOOL)!.read!(ctx, args as never);
      },
    };
  });
}
