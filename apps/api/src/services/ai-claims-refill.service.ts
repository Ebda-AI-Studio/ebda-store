/**
 * TRUE-FACTS-1: clear AI-written texts that state a claim outside the facts, then refill them through the same
 * guarded path. Started by the existing daily autofill sweep (`sweepStore`) and switched by `AI_CLAIMS_REFILL`:
 *   off (default)  nothing runs;
 *   dry            counts only, nothing is written, no model call;
 *   on             clears and refills, at most `limit` products per store per run (repeatable: the next run takes the next ones).
 * Only text the AI owns is touched: a field whose provenance is 'human' (or has none) is never read as a candidate, and
 * the guarded writer re-checks ownership and the stored value at write time, so a merchant edit made meanwhile wins
 * (Ruling NEVER-OVERWRITE-1). Merchant-owned FAQs (`manuallyEdited`) are never touched.
 */
import { storeDb, storeWriter } from '../lib/repo-factory';
import { writeAiFieldsGuarded, fillProductFields } from './ai-autofill.service';
import {
  NO_SHOP_FACTS,
  findForbiddenClaims,
  sourceTextOf,
  type ShopFacts,
} from '../lib/ai/true-facts';
import { loadShopFacts } from '../lib/ai/shop-facts';
import type { AiFieldSources } from '@ebda/shared';
import logger from '../lib/logger';

type ClaimsRefillMode = 'off' | 'dry' | 'on';

const CLAIMS_REFILL_PRODUCT_LIMIT = 25;

/** The searchable AI-owned text fields a shopper, a search engine or an AI assistant can read. */
const CLAIM_CHECKED_FIELDS = [
  'metaTitle',
  'metaTitleAr',
  'metaDescription',
  'metaDescriptionAr',
  'searchTerms',
] as const;

export function claimsRefillMode(
  env: Record<string, string | undefined> = process.env
): ClaimsRefillMode {
  const v = (env.AI_CLAIMS_REFILL ?? '').trim().toLowerCase();
  return v === 'on' || v === 'dry' ? v : 'off';
}

export interface ClaimsRefillResult {
  mode: ClaimsRefillMode;
  scanned: number;
  /** products with at least one AI-owned text that breaks the check */
  productsWithClaims: number;
  fieldsWithClaims: number;
  /** AI-drafted store FAQs that break the check */
  faqsWithClaims: number;
  cleared: number;
  refilled: number;
  faqsRemoved: number;
}

type Row = Record<string, unknown> & { id: string; aiFieldSources?: unknown };

/** The AI-owned fields of one product row that break the check (merchant-owned and untouched fields are never listed). */
// pq-allow(unused-export): exported for unit tests
export function claimBreakingFields(row: Row, facts: ShopFacts = NO_SHOP_FACTS): string[] {
  const sources = (row.aiFieldSources as AiFieldSources | null) ?? {};
  const ctx = {
    facts,
    sourceText: sourceTextOf(
      row.name as string | null,
      row.nameAr as string | null,
      row.description as string | null,
      row.descriptionAr as string | null
    ),
  };
  return CLAIM_CHECKED_FIELDS.filter(f => {
    const v = row[f];
    return (
      sources[f] === 'ai' &&
      typeof v === 'string' &&
      v.trim() !== '' &&
      findForbiddenClaims(v, ctx).length > 0
    );
  });
}

export async function claimsRefillStore(
  storeId: string,
  opts: {
    mode: ClaimsRefillMode;
    limit?: number;
    fill?: typeof fillProductFields;
  }
): Promise<ClaimsRefillResult> {
  const out: ClaimsRefillResult = {
    mode: opts.mode,
    scanned: 0,
    productsWithClaims: 0,
    fieldsWithClaims: 0,
    faqsWithClaims: 0,
    cleared: 0,
    refilled: 0,
    faqsRemoved: 0,
  };
  if (opts.mode === 'off') return out;
  const limit = opts.limit ?? CLAIMS_REFILL_PRODUCT_LIMIT;
  const fill = opts.fill ?? fillProductFields;
  const db = await storeDb(storeId);

  const products = (await db.product.findMany({
    where: { storeId, status: 'active', deletedAt: null },
    select: {
      id: true,
      name: true,
      nameAr: true,
      description: true,
      descriptionAr: true,
      metaTitle: true,
      metaTitleAr: true,
      metaDescription: true,
      metaDescriptionAr: true,
      searchTerms: true,
      aiFieldSources: true,
    },
  })) as unknown as Row[];
  out.scanned = products.length;

  let worked = 0;
  for (const p of products) {
    const bad = claimBreakingFields(p);
    if (bad.length === 0) continue;
    out.productsWithClaims++;
    out.fieldsWithClaims += bad.length;
    if (opts.mode === 'dry' || worked >= limit) continue;
    worked++;
    const baseline = Object.fromEntries(bad.map(f => [f, p[f] as string]));
    const { written } = await writeAiFieldsGuarded(
      storeId,
      p.id,
      baseline,
      Object.fromEntries(bad.map(f => [f, ''])),
      { overwrite: true, reindexReason: 'ai-claims-refill' }
    );
    out.cleared += written.length;
    if (written.length > 0) {
      // Same guarded path as every autofill: the check and the one retry run again; a text that still breaks it stays empty.
      const res = await fill(storeId, p.id, { op: 'sweep' });
      out.refilled += res.filled;
    }
  }

  // Store FAQs the AI drafted and nobody edited.
  const facts = await loadShopFacts(db, storeId).catch(() => NO_SHOP_FACTS);
  const faqs = (await db.storeFaq.findMany({
    where: { storeId, aiDrafted: true, manuallyEdited: false },
    select: { id: true, question: true, questionAr: true, answer: true, answerAr: true },
  })) as Array<{
    id: string;
    question: string;
    questionAr: string | null;
    answer: string;
    answerAr: string | null;
  }>;
  const badFaqIds = faqs
    .filter(f =>
      [f.question, f.questionAr, f.answer, f.answerAr].some(
        t => !!t && findForbiddenClaims(t, { facts, sourceText: 'Cash on Delivery' }).length > 0
      )
    )
    .map(f => f.id);
  out.faqsWithClaims = badFaqIds.length;
  if (opts.mode === 'on' && badFaqIds.length > 0) {
    const w = await storeWriter(storeId);
    const { count } = await w.storeFaq.deleteMany({
      where: {
        storeId,
        id: { in: badFaqIds.slice(0, limit) },
        aiDrafted: true,
        manuallyEdited: false,
      },
    });
    out.faqsRemoved = count;
  }

  logger.info(
    {
      storeId,
      mode: out.mode,
      scanned: out.scanned,
      productsWithClaims: out.productsWithClaims,
      fieldsWithClaims: out.fieldsWithClaims,
      faqsWithClaims: out.faqsWithClaims,
      cleared: out.cleared,
      refilled: out.refilled,
      faqsRemoved: out.faqsRemoved,
    },
    '[ai-claims-refill] store done'
  );
  return out;
}
