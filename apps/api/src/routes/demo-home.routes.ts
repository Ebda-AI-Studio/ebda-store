/**
 * Operator-only channel that fills a DEMO store's home page on its StoreDO (Ruling DEMO-SEED-DO-1). It replaces the home half
 * of `scripts/storedemo/seed.mjs`, which wrote through Prisma/Postgres and stopped working when Postgres was removed (N-17).
 * The demo home documents are built OUTSIDE the Worker by `scripts/storedemo/seed-home-do.mjs` (the same `build<X>Home`
 * builders the old seed used); this route only reads the inputs they need and saves + publishes the result through the
 * page-builder service, so the document goes through the same validation, revision and publish gate as an editor publish.
 *
 *   GET /api/v1/internal/demo-home/:slug   -> { storeId, slug, template, look, rev, source, definition, productIdBySlug }
 *   PUT /api/v1/internal/demo-home/:slug   { baseRev, definition } -> { rev, changed }
 *   GET /api/v1/internal/demo-home/:slug/images  -> { template, rows: [{ kind, id, url }] }   (catalogue photo URLs under demo/<template>/)
 *   PUT /api/v1/internal/demo-home/:slug/images  { updates: [{ kind, id, from, to }] } -> { updated }   (Ruling DEMO-REGEN-1)
 * The images channel rewrites ONLY a photo url that is already under https://media.ebda.app/demo/<this store's template>/ to
 * another url of the same shape (`<stem>.<hash8>.<webp|mp4>`), by row id, only while the row still holds `from`: product_images.url,
 * product_option_values.swatch_image_url and categories.image of a demo store. Nothing else is writable here.
 *
 * Dead unless the secret DEMO_SEED_TOKEN is set (wrangler secret): every path answers 404 without it, 403 on a wrong
 * bearer, and 403 NOT_DEMO for any store whose `is_demo` is false, so a merchant store can never be written here.
 * The home page only; the catalogue of a demo store already lives on its DO (cut over with every other store).
 */
import { Router, type Request, type Response, type NextFunction } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod/v3';
import { runInStoreScope } from '@ebda/database';
import { storeIdBySlug } from '../lib/definer';
import { storeRepo, storeWriter } from '../lib/repo-factory';
import { AppError } from '../middleware/error-handler';
import { getPageState, publishDraft, saveDraft } from '../services/page-builder.service';
import { clearDemoStoreCache } from '../lib/demo-store';
import logger from '../lib/logger';

const router = Router();
const HOME = 'home';
const SLUG = /^[a-z0-9][a-z0-9-]{1,62}$/;

function tokenOk(req: Request): boolean {
  const secret = process.env.DEMO_SEED_TOKEN;
  if (!secret || secret.length < 24) return false;
  const got = Buffer.from(String(req.headers.authorization ?? ''));
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

interface DemoStore {
  id: string;
  slug: string;
  template: string | null;
  look: string | null;
  ownerId: string;
}

/** The demo store behind `slug`, or an AppError: 404 unknown, 403 NOT_DEMO for a real store. */
async function demoStore(slug: string): Promise<DemoStore> {
  if (!SLUG.test(slug)) throw new AppError(400, 'VALIDATION', 'bad slug');
  const id = await storeIdBySlug(slug);
  if (!id) throw new AppError(404, 'NOT_FOUND', 'Store not found');
  const repo = await storeRepo(id);
  const row = (await repo.db.store.findUnique({
    where: { id },
    select: { id: true, slug: true, template: true, look: true, ownerId: true, isDemo: true },
  })) as (DemoStore & { isDemo: boolean }) | null;
  if (!row) throw new AppError(404, 'NOT_FOUND', 'Store not found');
  if (row.isDemo !== true) {
    logger.warn({ slug, storeId: id }, '[demo-home] refused: not a demo store');
    throw new AppError(403, 'NOT_DEMO', 'Only a demo store (is_demo) can be seeded here');
  }
  return row;
}

router.use((req: Request, _res: Response, next: NextFunction) => {
  if (!process.env.DEMO_SEED_TOKEN) return next(new AppError(404, 'NOT_FOUND', 'Not found'));
  if (!tokenOk(req)) return next(new AppError(403, 'FORBIDDEN', 'Forbidden'));
  next();
});

router.get('/:slug', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const store = await demoStore(req.params.slug);
    const data = await runInStoreScope(store.id, async () => {
      const state = await getPageState(store.id, HOME);
      if (!state) throw new AppError(404, 'NOT_FOUND', 'Store not found');
      const repo = await storeRepo(store.id);
      const products = (await repo.db.product.findMany({
        where: { storeId: store.id },
        select: { id: true, slug: true },
      })) as Array<{ id: string; slug: string }>;
      return {
        storeId: store.id,
        slug: store.slug,
        template: store.template,
        look: store.look,
        rev: state.rev,
        source: state.source,
        definition: state.definition,
        productIdBySlug: Object.fromEntries(products.map(p => [p.slug, p.id])),
      };
    });
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ success: true, data });
  } catch (e) {
    next(e);
  }
});

const KINDS = ['productImage', 'swatch', 'category'] as const;
type Kind = (typeof KINDS)[number];
// Already regex-escaped (a constant): the template part is validated against TEMPLATE before it is ever interpolated.
const IMG_PREFIX_RE = '^https://media\\.ebda\\.app/demo/';

/** The `to` shape for a store of `template`: a content-hashed file under its own prefix, nothing else. */
function hashedUrlRe(template: string): RegExp {
  return new RegExp(
    `${IMG_PREFIX_RE}${safeTemplate(template)}/[a-z0-9-]+\\.[0-9a-f]{8}\\.(webp|mp4)$`
  );
}
/** Any photo url under this template's prefix (plain or hashed): what a row may hold before and after. */
function ownUrlRe(template: string): RegExp {
  return new RegExp(
    `${IMG_PREFIX_RE}${safeTemplate(template)}/[a-z0-9-]+(\\.[0-9a-f]{8})?\\.(webp|mp4)$`
  );
}
const TEMPLATE = /^[a-z]{3,20}$/;
/** The template is interpolated into a RegExp only after this check (letters only, no metacharacter can get in). */
const safeTemplate = (t: string): string => {
  if (!TEMPLATE.test(t))
    throw new AppError(409, 'NO_TEMPLATE', 'demo store has no usable template');
  return t;
};

async function imageRows(storeId: string): Promise<Array<{ kind: Kind; id: string; url: string }>> {
  const repo = await storeRepo(storeId);
  const products = (await repo.db.product.findMany({
    where: { storeId },
    select: {
      images: { select: { id: true, url: true } },
      options: { select: { values: { select: { id: true, swatchImageUrl: true } } } },
    },
  })) as Array<{
    images: Array<{ id: string; url: string }>;
    options: Array<{ values: Array<{ id: string; swatchImageUrl: string | null }> }>;
  }>;
  const cats = (await repo.db.category.findMany({
    where: { storeId },
    select: { id: true, image: true },
  })) as Array<{ id: string; image: string | null }>;
  const rows: Array<{ kind: Kind; id: string; url: string }> = [];
  for (const p of products) {
    for (const i of p.images) rows.push({ kind: 'productImage', id: i.id, url: i.url });
    for (const o of p.options)
      for (const v of o.values)
        if (v.swatchImageUrl) rows.push({ kind: 'swatch', id: v.id, url: v.swatchImageUrl });
  }
  for (const c of cats) if (c.image) rows.push({ kind: 'category', id: c.id, url: c.image });
  return rows;
}

router.get('/:slug/images', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const store = await demoStore(req.params.slug);
    if (!store.template || !TEMPLATE.test(store.template))
      throw new AppError(409, 'NO_TEMPLATE', 'demo store has no template');
    const own = ownUrlRe(store.template);
    const data = await runInStoreScope(store.id, async () => ({
      template: store.template,
      rows: (await imageRows(store.id)).filter(r => own.test(r.url)),
    }));
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ success: true, data });
  } catch (e) {
    next(e);
  }
});

const imagesBody = z.object({
  updates: z
    .array(
      z.object({
        kind: z.enum(KINDS),
        id: z.string().min(1).max(64),
        from: z.string().max(300),
        to: z.string().max(300),
      })
    )
    .min(1)
    .max(1000),
});

router.put('/:slug/images', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const store = await demoStore(req.params.slug);
    if (!store.template || !TEMPLATE.test(store.template))
      throw new AppError(409, 'NO_TEMPLATE', 'demo store has no template');
    const body = imagesBody.parse(req.body);
    const own = ownUrlRe(store.template);
    const toRe = hashedUrlRe(store.template);
    for (const u of body.updates)
      if (!own.test(u.from) || !toRe.test(u.to))
        throw new AppError(400, 'VALIDATION', `url outside demo/${store.template}/: ${u.id}`);
    const data = await runInStoreScope(store.id, async () => {
      const held = new Map((await imageRows(store.id)).map(r => [`${r.kind}:${r.id}`, r.url]));
      // Per-row compare-and-set, no batch transaction: a row already on `to` counts as done (a re-run after a mid-batch
      // failure completes the rest and changes nothing twice); a row holding anything else than `from` is refused, and a row
      // id of another store is simply not in `held` (rows are listed through THIS store only).
      for (const u of body.updates) {
        const cur = held.get(`${u.kind}:${u.id}`);
        if (cur !== u.from && cur !== u.to)
          throw new AppError(
            409,
            'STALE',
            `row ${u.kind}:${u.id} no longer holds the expected url`
          );
      }
      const w = await storeWriter(store.id);
      let updated = 0;
      let skipped = 0;
      const changed = (r: unknown) => (r as { count?: number } | null)?.count ?? 0;
      for (const u of body.updates) {
        if (u.from === u.to || held.get(`${u.kind}:${u.id}`) === u.to) {
          skipped++; // already on the new url
          continue;
        }
        let n: number;
        if (u.kind === 'productImage')
          n = changed(
            await w.productImage.updateMany({
              where: { id: u.id, url: u.from },
              data: { url: u.to },
            })
          );
        else if (u.kind === 'swatch')
          n = changed(
            await w.productOptionValue.updateMany({
              where: { id: u.id, swatchImageUrl: u.from },
              data: { swatchImageUrl: u.to },
            })
          );
        else
          n = changed(
            await w.category.updateMany({
              where: { id: u.id, storeId: store.id, image: u.from },
              data: { image: u.to },
            })
          );
        if (n > 0) updated += n;
        else skipped++; // matched no row (changed under us): the next run's read-back decides
      }
      return { updated, skipped };
    });
    clearDemoStoreCache();
    logger.info(
      { slug: store.slug, storeId: store.id, updated: data.updated, skipped: data.skipped },
      '[demo-home] images rewritten'
    );
    res.json({ success: true, data });
  } catch (e) {
    next(e);
  }
});

const putBody = z.object({
  baseRev: z.number().int().min(0),
  definition: z.record(z.unknown()),
});

router.put('/:slug', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const store = await demoStore(req.params.slug);
    const body = putBody.parse(req.body);
    const data = await runInStoreScope(store.id, async () => {
      const saved = await saveDraft({
        storeId: store.id,
        pageKey: HOME,
        baseRev: body.baseRev,
        definition: body.definition as never,
        userId: store.ownerId,
      });
      if (!saved.ok)
        throw new AppError(saved.status, saved.code, saved.message, {
          errors: saved.errors ?? [],
        });
      const pub = await publishDraft({
        storeId: store.id,
        pageKey: HOME,
        baseRev: saved.value.rev,
        userId: store.ownerId,
      });
      if (!pub.ok)
        throw new AppError(pub.status, pub.code, pub.message, { errors: pub.errors ?? [] });
      return { rev: pub.value.rev };
    });
    clearDemoStoreCache();
    logger.info({ slug: store.slug, storeId: store.id, rev: data.rev }, '[demo-home] published');
    res.json({ success: true, data: { ...data, changed: true } });
  } catch (e) {
    next(e);
  }
});

export default router;
