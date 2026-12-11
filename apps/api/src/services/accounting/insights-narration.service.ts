/**
 * Insights Narration Service — Accounting Batch 4
 *
 * Reads the latest snapshot rows for a store and asks Gemini Flash Lite
 * to produce a 1-2 sentence bilingual narrative (EN + AR).
 *
 * Returns null when:
 *   - Store.aiNarrationEnabled is false
 *   - There is insufficient data (< min required rows)
 *   - Gemini errors out (graceful — callers show raw numbers instead)
 *
 * Computed on demand, never stored. It takes seconds, so it has its own route (GET /insights/narration/<scope>): no page
 * waits for it to show its numbers.
 */

import { currentStoreId, prisma, runInStoreScope, withStore } from '@ebda/database';
import { storeDb } from '../../lib/repo-factory';
import { callGemini } from './gemini-ai.service';
import logger from '../../lib/logger';
import { promptData } from '../../smart-layer/money';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export type NarrationScope = 'cohort' | 'funnel' | 'segment';

export interface Narration {
  en: string;
  ar: string;
}

/** The segment names the merchant reads on the segments page (insights.segments.segment in the admin texts). */
const SEGMENT_NAMES: Record<string, { en: string; ar: string }> = {
  vip: { en: 'VIP', ar: 'VIP' },
  loyal: { en: 'Loyal', ar: 'مخلص' },
  potential: { en: 'Active Buyer', ar: 'مشتري نشط' },
  new_customer: { en: 'New', ar: 'جديد' },
  at_risk: { en: 'At Risk', ar: 'في خطر' },
  hibernating: { en: 'Hibernating', ar: 'خامل' },
  lost: { en: 'Lost', ar: 'مفقود' },
};

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The Arabic sentence as an Arabic reader should get it: a segment name the model left in English is put in Arabic, and a sentence
 * that still holds an English phrase (two Latin words in a row, the shop's own name aside) is dropped. No sentence is better
 * than half a one.
 */
function arabicOnly(text: unknown, storeName: string): string {
  if (typeof text !== 'string') return '';
  // The shop's own name is set aside FIRST ("New Look" is not the segment "New"): the odd parts are the name as it was written.
  const name = escapeRe(storeName.trim());
  const parts = name
    ? text.split(new RegExp(`(?<![A-Za-z0-9])(${name})(?![A-Za-z0-9])`, 'gi'))
    : [text];
  const said = parts.map((part, i) => (i % 2 ? part : segmentsInArabic(part)));
  const rest = said.filter((_, i) => i % 2 === 0).join(' · ');
  return /[A-Za-z]{2,}[\s_-]+[A-Za-z]{2,}/.test(rest) ? '' : said.join('').trim();
}

function segmentsInArabic(text: string): string {
  let out = text.replace(/(\d)\s*EGP\b/g, '$1 جنيه');
  for (const [key, name] of Object.entries(SEGMENT_NAMES)) {
    const spoken = key.replace(/_/g, '[ _-]');
    out = out.replace(
      new RegExp(`\\b(?:${spoken}|${escapeRe(name.en)})(?:\\s+customers?)?\\b`, 'gi'),
      name.ar
    );
  }
  return out;
}

// ---------------------------------------------------------------------------
// Main export
// ---------------------------------------------------------------------------

/**
 * Generates a bilingual insight narrative for the given scope.
 *
 * Returns null on any of: narration disabled, too few rows, Gemini error.
 * Never throws.
 */
export async function generateInsightNarration(
  storeId: string,
  scope: NarrationScope
): Promise<Narration | null> {
  // The snapshot tables read below (customer_cohort_snapshots,
  // customer_rfm_snapshots, funnel_snapshots) carry STRICT RLS policies, and
  // insights.routes.ts runs this as a sibling of its `readInStoreContext`
  // reads, i.e. with no context: under `ebda_app` every narration came back
  // null. A store scope, not a transaction, because a Gemini call sits
  // between the reads.
  if (!UUID_RE.test(storeId)) return null;
  return runInStoreScope(storeId, () => narrate(storeId, scope));
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function narrate(storeId: string, scope: NarrationScope): Promise<Narration | null> {
  // Check store-level opt-in
  let store: { aiNarrationEnabled: boolean; name: string; currency: string } | null = null;
  try {
    store = await withStore(storeId, tx =>
      tx.store.findUnique({
        where: { id: storeId },
        select: { aiNarrationEnabled: true, name: true, currency: true },
      })
    );
  } catch (err) {
    logger.warn({ err, storeId, scope }, 'insights-narration: failed to load store');
    return null;
  }

  if (!store?.aiNarrationEnabled) return null;

  try {
    const said =
      scope === 'cohort'
        ? await narrateCohort(storeId, store.name)
        : scope === 'funnel'
          ? await narrateFunnel(storeId, store.name)
          : await narrateSegment(storeId, store.name, store.currency);
    return said && { en: said.en, ar: arabicOnly(said.ar, store.name) };
  } catch (err) {
    // Graceful fallback — UI shows raw numbers without narration
    logger.warn({ err, storeId, scope }, 'insights-narration: gemini call failed, returning null');
    return null;
  }
}

// ---------------------------------------------------------------------------
// Scope-specific helpers
// ---------------------------------------------------------------------------

async function narrateCohort(storeId: string, storeName: string): Promise<Narration | null> {
  // Top 6 cohorts by month-3 retention (periodOffset = 3)
  const cohorts = await (
    await storeDb(currentStoreId())
  ).customerCohortSnapshot.findMany({
    where: { storeId, periodOffset: 3 },
    orderBy: { cohortMonth: 'desc' },
    take: 6,
  });

  if (cohorts.length < 2) return null;

  const prompt = `Summarize in 1-2 sentences (English + Arabic) any notable retention trend across these monthly cohorts for the store "${storeName}". Each row shows the cohort month, period offset 3 (3 months after first order), active customer count, and cohort size (customers).\n\nData: ${promptData(
    cohorts.map(c => ({
      month: c.cohortMonth,
      active: c.customersActive,
      cohortSize: c.customersTotal,
    }))
  )}\n\nReturn STRICT JSON: { "en": "...", "ar": "..." }`;

  return callGemini<Narration>({ prompt, feature: 'insights-narration-cohort', storeId });
}

async function narrateFunnel(storeId: string, storeName: string): Promise<Narration | null> {
  const funnels = await (
    await storeDb(currentStoreId())
  ).funnelSnapshot.findMany({
    where: { storeId },
    orderBy: { periodDate: 'desc' },
    take: 14,
  });

  if (funnels.length < 3) return null;

  const prompt = `Summarize in 1-2 sentences (English + Arabic) any notable change in the checkout funnel for "${storeName}". Compare yesterday's data vs the 7-day trailing average. Drop-off rates between steps are the most important signal.\n\nData (newest first): ${promptData(
    funnels.map(f => ({
      date: f.periodDate,
      carts: f.cartsCreated,
      checkouts: f.checkoutsStarted,
      completed: f.ordersCompleted,
      abandoned: f.ordersAbandoned,
    }))
  )}\n\nReturn STRICT JSON: { "en": "...", "ar": "..." }`;

  return callGemini<Narration>({ prompt, feature: 'insights-narration-funnel', storeId });
}

async function narrateSegment(
  storeId: string,
  storeName: string,
  currency: string
): Promise<Narration | null> {
  const segments = await (
    await storeDb(currentStoreId())
  ).customerRfmSnapshot.groupBy({
    by: ['segment'],
    where: { storeId },
    _count: { id: true },
    _sum: { monetaryFils: true },
  });

  if (segments.length === 0) return null;

  // Customers who moved between segments (movers reveal churn/recovery signals)
  const movers = await (
    await storeDb(currentStoreId())
  ).customerRfmSnapshot.findMany({
    where: { storeId, previousSegment: { not: null } },
    select: { segment: true, previousSegment: true },
    take: 100,
  });
  const moves = movers.filter(m => m.previousSegment && m.previousSegment !== m.segment);

  const prompt = `Summarize in 1-2 sentences (English + Arabic) the customer segment health for "${storeName}". Segments: ${promptData(
    segments.map(s => ({
      segment: SEGMENT_NAMES[s.segment]?.en ?? s.segment,
      segmentAr: SEGMENT_NAMES[s.segment]?.ar ?? s.segment,
      count: s._count.id,
      revenue: Number(s._sum.monetaryFils ?? 0),
    })),
    currency
  )}. Quote a revenue exactly as written, with its currency. The Arabic text uses segmentAr and has no English words. Notable segment movements (up to 5): ${promptData(
    moves.slice(0, 5).map(m => ({
      from: SEGMENT_NAMES[m.previousSegment ?? '']?.en ?? m.previousSegment,
      fromAr: SEGMENT_NAMES[m.previousSegment ?? '']?.ar ?? m.previousSegment,
      to: SEGMENT_NAMES[m.segment]?.en ?? m.segment,
      toAr: SEGMENT_NAMES[m.segment]?.ar ?? m.segment,
    }))
  )}\n\nReturn STRICT JSON: { "en": "...", "ar": "..." }`;

  return callGemini<Narration>({ prompt, feature: 'insights-narration-segment', storeId });
}
