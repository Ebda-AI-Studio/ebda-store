/**
 * Public read of a store's layout settings — used by the storefront's
 * <HomeComposition> to decide which sections to render and how. No auth
 * required; the data is layout-only (no PII), and it must load fast on
 * cold-cache page loads.
 */

import { Router, Request, Response, NextFunction } from 'express';
import { lookupStoreCached } from '../lib/store-directory';
import { isSectionPageKind, normalizeLegacyTemplate, resolveLayoutSettings } from '@ebda/shared';
import { redis } from '../services/redis.service';
import { readInStoreContext } from '../lib/store-scoped-read';
import { storeDb, storeRepo } from '../lib/repo-factory';
import { customersById } from '../lib/jobs/store-db';
import {
  getPublishedDefinition,
  getPublishedPageDocument,
  getPreviewDefinition,
  previewTokenKey,
} from '../services/page-builder.service';
import { testimonialAuthorName } from '../lib/testimonial-author';
import { getCached } from '../lib/public-cache';
import { layoutCacheKey } from '../lib/layout-cache-key';

const router = Router();

/**
 * The store row both the draft and committed paths resolve against (template baseline, one round trip).
 * `stores` is under RLS (R-EBDA-005): an ACTIVE store with this id through the lookup definer, then its row inside its
 * own scope.
 */
async function loadStore(storeId: string) {
  return readInStoreContext(storeId, async () =>
    (await storeDb(storeId)).store.findUnique({
      where: { id: storeId },
      select: { layoutSettings: true, template: true, look: true },
    })
  );
}

/**
 * The committed (published) layout response. Visual builder (additive): the page document the storefront renders —
 * the PUBLISHED revision (never a draft) when it agrees with layout_settings, else the layout-derived document — plus
 * its rev for provenance. `layout` is unchanged so a storefront/admin deploy that predates the builder keeps working
 * across the deploy gap.
 */
async function committedBody(
  storeId: string,
  store: NonNullable<Awaited<ReturnType<typeof loadStore>>>
) {
  const templateId = normalizeLegacyTemplate(store.template);
  const layout = resolveLayoutSettings(store.layoutSettings, templateId, store.look);
  const { definition, rev } = await getPublishedDefinition(
    storeId,
    layout,
    templateId,
    undefined,
    store.look
  );
  return { success: true, data: { layout, definition, rev } };
}

router.get('/stores/:storeId/layout', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const hit = await lookupStoreCached({ id: req.params.storeId }, ['active']);
    if (!hit) {
      res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Store not found' },
      });
      return;
    }
    const storeId = hit.id;

    // Committed layout response cache, EVERY store (PERF-LAYOUT-CACHE; it was the demo showroom only, DEMO-LAYOUT-PURGE-1):
    // the layout is 2-3 StoreDO reads (store row, published home revision) on every storefront page load, one of the most
    // requested public routes. CACHE CLASS: page content a merchant just published, so EVENT-invalidated. Its inputs are the
    // store row's `layoutSettings` / `template` / `look` and the PUBLISHED home revision; every writer of any of them (publish,
    // rollback, legacy layout PUT, template switch, look apply) ends in `bustStoreCaches`, which clears this key
    // (tests/unit/layout-cache-writers-purge.test.ts pins each writer). The store's status is checked against the directory
    // ABOVE, before the cache, so a suspended or deleted store is never served from it. The fill goes through `getCached`, so
    // a read that raced a publish cannot write the old layout back (generation guard). Residual: KV deletes reach other data
    // centres within <= 60 s (NZ-D1), so a visitor elsewhere may see the previous layout for up to that long; TTL 120 s is
    // only the outer bound. Draft previews bypass it.
    const wantsDraft =
      typeof req.query._layoutDraft === 'string' && req.query._layoutDraft.length > 0;
    if (!wantsDraft) {
      const committed = await getCached(
        layoutCacheKey(storeId),
        120,
        async () => {
          const store = await loadStore(storeId);
          return store ? committedBody(storeId, store) : null;
        },
        // an unknown store row is answered 404 and never stored (a store created a second later must render at once)
        { cacheIf: v => v !== null }
      );
      if (!committed) {
        res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Store not found' },
        });
        return;
      }
      res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=120');
      res.json(committed);
      return;
    }

    const store = await loadStore(storeId);
    if (!store) {
      res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Store not found' },
      });
      return;
    }
    const templateId = normalizeLegacyTemplate(store.template);

    // Real-time preview path (Ahmad 2026-05-20): when the merchant clicks
    // "Preview unsaved changes" in admin page-builder, the storefront iframe
    // reloads with ?_layoutDraft=<token>. We look up the token in Redis and
    // return the draft layout instead of the committed DB row. Tokens are
    // scoped to storeId so a leaked token can't preview another store.
    const draftToken =
      typeof req.query._layoutDraft === 'string' && req.query._layoutDraft.length > 0
        ? req.query._layoutDraft
        : null;
    if (draftToken) {
      const draft = await redis.get<unknown>(`layout-preview:${storeId}:${draftToken}`, true);
      if (draft) {
        // 2026-05-20: draft payload shape is now a bundle `{ layout,
        // typography?, theme? }` so the storefront can also preview global
        // typography zone edits + theme changes (palette, card-level flags).
        // Legacy clients that posted a bare layout get auto-wrapped server-
        // side; here we accept either shape for safety.
        const draftBundle =
          draft && typeof draft === 'object' && ('layout' in draft || 'typography' in draft)
            ? (draft as {
                layout?: unknown;
                typography?: unknown;
                theme?: unknown;
                settings?: unknown;
              })
            : { layout: draft, typography: undefined, theme: undefined, settings: undefined };
        const layout = resolveLayoutSettings(draftBundle.layout, templateId, store.look);
        res.setHeader('Cache-Control', 'private, no-store');
        res.json({
          success: true,
          data: {
            layout,
            typography: draftBundle.typography,
            theme: draftBundle.theme,
            // settings carries navMenu / footerLinks / utilityBar from the
            // page-builder preview POST so the storefront can render nav/footer
            // changes before the merchant saves them. Only present on fresh
            // drafts that include the settings bundle (2026-06-17+).
            settings: draftBundle.settings,
            isDraft: true,
          },
        });
        return;
      }
      // Token expired or never existed — fall through to committed layout
      // so the preview at least shows the saved state rather than a 404.
    }

    res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=120');
    res.json(await committedBody(storeId, store));
  } catch (error) {
    next(error);
  }
});

/**
 * GET /public/stores/:storeId/pages/:kind   (kind = product | collection | cart)
 * The PUBLISHED section document of a product, collection or cart page (the default document, which
 * equals today's render, when the merchant never saved one). Never a draft: the editor canvas reads its
 * draft through `builder-preview`. CACHE CLASS: BOUNDED-stale, same as `/layout`: the storefront fetch
 * carries the `layout:<storeId>` tag and every publish / rollback purges it (`bustStoreCaches`).
 */
router.get(
  '/stores/:storeId/pages/:kind',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { storeId, kind } = req.params;
      if (!isSectionPageKind(kind)) {
        res
          .status(404)
          .json({ success: false, error: { code: 'PAGE_NOT_FOUND', message: 'Unknown page' } });
        return;
      }
      // `stores` is under RLS: only an ACTIVE store resolves, through the lookup definer.
      const hit = await lookupStoreCached({ id: storeId }, ['active']);
      if (!hit) {
        res
          .status(404)
          .json({ success: false, error: { code: 'NOT_FOUND', message: 'Store not found' } });
        return;
      }
      const { definition, rev } = await getPublishedPageDocument(hit.id, kind);
      res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=120');
      res.json({ success: true, data: { definition, rev } });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /public/stores/:storeId/builder-preview?token=<t>
 * The visual builder canvas: the working DRAFT document for a valid,
 * store-scoped preview token (minted by the authenticated
 * `POST /admin/stores/:storeId/builder/pages/:pageKey/preview-token`).
 * Unknown/expired token -> 404, and never cacheable anywhere.
 */
router.get(
  '/stores/:storeId/builder-preview',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      res.setHeader('Cache-Control', 'private, no-store');
      const { storeId } = req.params;
      const token = typeof req.query.token === 'string' ? req.query.token : '';
      if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) {
        res
          .status(404)
          .json({ success: false, error: { code: 'NOT_FOUND', message: 'Preview not found' } });
        return;
      }
      const entry = await redis.get<{ pageKey?: string }>(previewTokenKey(storeId, token), true);
      if (!entry || typeof entry.pageKey !== 'string') {
        res
          .status(404)
          .json({ success: false, error: { code: 'NOT_FOUND', message: 'Preview not found' } });
        return;
      }
      const doc = await getPreviewDefinition(storeId, entry.pageKey);
      if (!doc) {
        res
          .status(404)
          .json({ success: false, error: { code: 'NOT_FOUND', message: 'Store not found' } });
        return;
      }
      res.json({ success: true, data: doc });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /public/stores/:storeId/testimonials
 * Returns approved store-wide reviews suitable for the home page testimonial
 * row. Filters: minimum rating, optional verified-purchase only. Capped at
 * `limit` (default 6) and ordered by rating DESC, recent first.
 *
 * Empty result is valid — the storefront hides the section when no
 * qualifying reviews exist.
 */
router.get(
  '/stores/:storeId/testimonials',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { storeId } = req.params;
      const minRating = Math.max(
        1,
        Math.min(5, parseInt((req.query.minRating as string) || '4', 10))
      );
      const verifiedOnly = req.query.verifiedOnly === 'true';
      const limit = Math.max(1, Math.min(20, parseInt((req.query.limit as string) || '6', 10)));

      // Strict RLS (R-EBDA-001): `reviews` and `users` are store-scoped, and a
      // public request carries no tenant context, so this read must enter the
      // store's scope or it returns [] — which hid the testimonials section on
      // every store (found by the Dahab pilot, 2026-10-07).
      const repo = await storeRepo(storeId);
      const rows = await readInStoreContext(storeId, () =>
        repo.db.review.findMany({
          where: {
            storeId,
            status: 'published',
            rating: { gte: minRating },
            ...(verifiedOnly ? { verifiedPurchase: true } : {}),
          },
          // Postgres joins the buyer; a store on its Durable Object cannot (a platform row), so it is attached below
          ...(repo.backend === 'do'
            ? {}
            : { include: { customer: { select: { firstName: true, lastName: true } } } }),
          orderBy: [{ rating: 'desc' }, { createdAt: 'desc' }],
          take: limit,
        })
      );
      const buyers =
        repo.backend === 'do'
          ? await customersById(
              storeId,
              rows.map(r => r.customerId)
            )
          : new Map();
      const reviews = rows.map(r => ({
        ...r,
        customer:
          (r as { customer?: { firstName: string | null; lastName: string | null } | null })
            .customer ?? (r.customerId ? (buyers.get(r.customerId) ?? null) : null),
      }));

      const testimonials = reviews.map(r => ({
        id: r.id,
        rating: r.rating,
        title: r.title,
        comment: r.body,
        // null when there is no usable name: the storefront renders its own localized label
        // (an English 'Customer' or a bare '.' read wrong on every Arabic page).
        authorName: testimonialAuthorName(r.customer),
        authorCity: null as string | null,
        createdAt: r.createdAt.toISOString(),
      }));

      res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=600');
      res.json({ success: true, data: { testimonials } });
    } catch (error) {
      next(error);
    }
  }
);

export default router;
