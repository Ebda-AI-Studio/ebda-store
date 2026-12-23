/**
 * TRUE-FACTS-1: replace AI-written texts that state a claim outside the facts. Started by the existing daily autofill
 * sweep (`sweepStore`) and switched by `AI_CLAIMS_REFILL`:
 *   off (default)  nothing runs;
 *   dry            counts only: nothing is written, no model call;
 *   on             regenerates the offending fields through the guarded writer, at most `limit` products per store per run.
 *
 * A text is never cleared first. The guarded writer generates, checks, and swaps the old value for the new one in ONE
 * write that re-checks ownership and the value it saw (Ruling NEVER-OVERWRITE-1: a merchant edit made meanwhile wins).
 * No replacement (quota, error, model down, new text breaks the rule too) = the old text stays and is counted as `left`:
 * it needs a person or a later run. Merchant-owned text, and FAQs a merchant edited, are never touched.
 *
 * The judge is the SAME context the writers use (`seoClaimContext`, `searchTermsClaimContext`, `storeFaqClaimContext`
 * in lib/ai/true-facts.ts), so what a writer accepts is never flagged here and a second run changes nothing.
 *
 * What limits a text that stays bad: `limit` products per store per run (a store's cost per day is bounded), and the
 * start point of the run rotates by day, so the same stuck products do not starve the others.
 */
import { storeDb, storeWriter } from '../lib/repo-factory';
import { fillProductFields } from './ai-autofill.service';
import {
  NO_SHOP_FACTS,
  findForbiddenClaims,
  seoClaimContext,
  searchTermsClaimContext,
  storeFaqClaimContext,
} from '../lib/ai/true-facts';
import { loadShopFacts, paymentWaysLine } from '../lib/ai/shop-facts';
import type { AiFieldSources } from '@ebda/shared';
import logger from '../lib/logger';
import { purgeShopAfterWrite } from '../lib/shop-purge';

type ClaimsRefillMode = 'off' | 'dry' | 'on';

const CLAIMS_REFILL_PRODUCT_LIMIT = 25;
const PAGE_SIZE = 200;
const DAY_MS = 86_400_000;

const META_FIELDS = ['metaTitle', 'metaTitleAr', 'metaDescription', 'metaDescriptionAr'] as const;
/** The searchable AI-owned text fields a shopper, a search engine or an AI assistant can read. */
const CLAIM_CHECKED_FIELDS = [...META_FIELDS, 'searchTerms'] as const;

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
  /** fields replaced by a new text that passes the check */
  refilled: number;
  /** fields that still break the check after this run (old text kept): a person or a later run */
  left: number;
  /** FAQs hidden (isActive off), never deleted */
  faqsHidden: number;
}

type Row = Record<string, unknown> & { id: string; aiFieldSources?: unknown };

interface StoreWords {
  storeName?: string | null;
  storeNameAr?: string | null;
}

/** The AI-owned fields of one product row that break the check (merchant-owned and untouched fields are never listed). */
// pq-allow(unused-export): exported for unit tests
export function claimBreakingFields(
  row: Row,
  store: StoreWords & { categoryNames?: string[] } = {}
): string[] {
  const sources = (row.aiFieldSources as AiFieldSources | null) ?? {};
  const src = {
    ...store,
    name: row.name as string | null,
    nameAr: row.nameAr as string | null,
    description: row.description as string | null,
    descriptionAr: row.descriptionAr as string | null,
  };
  const seo = seoClaimContext(src);
  const words = searchTermsClaimContext(src);
  return CLAIM_CHECKED_FIELDS.filter(f => {
    const v = row[f];
    return (
      sources[f] === 'ai' &&
      typeof v === 'string' &&
      v.trim() !== '' &&
      findForbiddenClaims(v, f === 'searchTerms' ? words : seo).length > 0
    );
  });
}

export async function claimsRefillStore(
  storeId: string,
  opts: {
    mode: ClaimsRefillMode;
    limit?: number;
    fill?: typeof fillProductFields;
    now?: number;
  }
): Promise<ClaimsRefillResult> {
  const out: ClaimsRefillResult = {
    mode: opts.mode,
    scanned: 0,
    productsWithClaims: 0,
    fieldsWithClaims: 0,
    faqsWithClaims: 0,
    refilled: 0,
    left: 0,
    faqsHidden: 0,
  };
  if (opts.mode === 'off') return out;
  const limit = opts.limit ?? CLAIMS_REFILL_PRODUCT_LIMIT;
  const fill = opts.fill ?? fillProductFields;
  const db = await storeDb(storeId);

  const store = (await db.store.findUnique({
    where: { id: storeId },
    select: { name: true, nameAr: true, description: true },
  })) as { name: string | null; nameAr: string | null; description: string | null } | null;
  const cats = (await db.category.findMany({
    where: { storeId },
    select: { id: true, name: true, nameAr: true },
  })) as Array<{ id: string; name: string | null; nameAr: string | null }>;
  const catWords = new Map(
    cats.map(c => [c.id, [c.name, c.nameAr].filter((v): v is string => !!v)])
  );

  // The product scan is paged by id, in dry mode too: one query never reads a whole big catalogue.
  const bad: Array<{ id: string; fields: string[] }> = [];
  let after: string | undefined;
  for (;;) {
    const page = (await db.product.findMany({
      where: {
        storeId,
        status: 'active',
        deletedAt: null,
        ...(after ? { id: { gt: after } } : {}),
      },
      orderBy: { id: 'asc' },
      take: PAGE_SIZE,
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
        categories: { select: { categoryId: true } },
      },
    })) as unknown as Array<Row & { categories?: Array<{ categoryId: string }> }>;
    for (const p of page) {
      out.scanned++;
      const fields = claimBreakingFields(p, {
        storeName: store?.name,
        storeNameAr: store?.nameAr,
        categoryNames: (p.categories ?? []).flatMap(c => catWords.get(c.categoryId) ?? []),
      });
      if (fields.length === 0) continue;
      out.productsWithClaims++;
      out.fieldsWithClaims += fields.length;
      bad.push({ id: p.id, fields });
    }
    if (page.length < PAGE_SIZE) break;
    after = page[page.length - 1].id;
  }
  out.left = out.fieldsWithClaims;

  if (opts.mode === 'on' && bad.length > 0) {
    const day = Math.floor((opts.now ?? Date.now()) / DAY_MS);
    const start = (day * limit) % bad.length;
    const todays = [...bad.slice(start), ...bad.slice(0, start)].slice(0, limit);
    for (const b of todays) {
      let res;
      try {
        // Only the offending fields; the AI-owned value is replaced in one guarded write, never cleared first.
        res = await fill(storeId, b.id, { op: 'sweep', refreshStale: true, onlyFields: b.fields });
      } catch (err) {
        logger.warn(
          { err, storeId, productId: b.id },
          '[ai-claims-refill] a product failed, its text stays'
        );
        continue;
      }
      const n = Math.min(res.filled, b.fields.length);
      out.refilled += n;
      out.left -= n;
      if (res.capped || res.rateLimited) break; // quota or provider stop: the rest stays, counted as left
    }
  }

  // Store FAQs the AI drafted and nobody edited. The judge reads what the FAQ writer reads.
  const facts = await loadShopFacts(db, storeId).catch(() => NO_SHOP_FACTS);
  const faqs = (await db.storeFaq.findMany({
    where: { storeId, aiDrafted: true, manuallyEdited: false, isActive: true },
    select: { id: true, question: true, questionAr: true, answer: true, answerAr: true },
  })) as Array<{
    id: string;
    question: string;
    questionAr: string | null;
    answer: string;
    answerAr: string | null;
  }>;
  if (faqs.length > 0) {
    const prods = (await db.product.findMany({
      where: { storeId, status: 'active', deletedAt: null },
      select: { name: true, nameAr: true },
      take: 500,
    })) as Array<{ name: string | null; nameAr: string | null }>;
    const pay = (await db.paymentConfig.findMany({
      where: { storeId, isEnabled: true },
      select: { provider: true, supportedMethods: true },
    })) as Array<{ provider: string; supportedMethods: string[] | null }>;
    const ctx = storeFaqClaimContext(facts, {
      storeName: store?.name,
      storeNameAr: store?.nameAr,
      description: store?.description,
      categoryNames: cats
        .flatMap(c => [c.name, c.nameAr])
        .filter(Boolean)
        .join(', '),
      productNames: prods
        .flatMap(p => [p.name, p.nameAr])
        .filter(Boolean)
        .join(', '),
      paymentWays: paymentWaysLine(pay),
    });
    const badFaqIds = faqs
      .filter(f =>
        [f.question, f.questionAr, f.answer, f.answerAr].some(
          t => !!t && findForbiddenClaims(t, ctx).length > 0
        )
      )
      .map(f => f.id);
    out.faqsWithClaims = badFaqIds.length;
    if (opts.mode === 'on' && badFaqIds.length > 0) {
      // Hidden, never deleted: the FAQ has no replacement, and a person can switch it on again.
      const w = await storeWriter(storeId);
      const { count } = await w.storeFaq.updateMany({
        where: {
          storeId,
          id: { in: badFaqIds },
          aiDrafted: true,
          manuallyEdited: false,
        },
        data: { isActive: false },
      });
      out.faqsHidden = count;
      if (count > 0) await purgeShopAfterWrite(storeId);
    }
  }

  logger.info(
    {
      storeId,
      mode: out.mode,
      scanned: out.scanned,
      productsWithClaims: out.productsWithClaims,
      fieldsWithClaims: out.fieldsWithClaims,
      faqsWithClaims: out.faqsWithClaims,
      refilled: out.refilled,
      left: out.left,
      faqsHidden: out.faqsHidden,
    },
    '[ai-claims-refill] store done'
  );
  return out;
}
