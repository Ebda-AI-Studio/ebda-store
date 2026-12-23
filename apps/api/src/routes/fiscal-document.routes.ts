import { Router, Request, Response, NextFunction } from 'express';
import {
  fiscalArchiveDocHub,
  fiscalArchiveHub,
  fiscalArchiveStoresHub,
} from '../lib/fiscal-archive-hub';
import { hubStoresById } from '../lib/platform-hub';
import { archiveBucket, backfillOne } from '../lib/fiscal-archive-do';
import {
  listArchivedStores,
  loadArchive,
  pageArchivedDocuments,
  withArchivedEta,
} from '../lib/fiscal-archive-store';
import { hubOnD1 } from '../lib/platform-hub';
import { z } from 'zod/v3';
import { prisma, withUser } from '@ebda/database';
import { authenticate, authorize } from '../middleware/auth';
import { requireStoreAccess } from '../middleware/store-access';
import { requireMfaEnrolled } from '../middleware/require-mfa';
import { adminReadLimiter, exportLimiter } from '../middleware/security';
import { FiscalDocumentService } from '../services/fiscal-document.service';
import { renderFiscalDocumentHtml } from '../services/fiscal-document-render';
import { ensureBarcodeShapesForHtml } from '../lib/barcode-shapes';
import { fiscalArchive, fiscalArchiveStores } from '../lib/definer';
import {
  defaultPeriod,
  fiscalStoreSummary,
  pageFiscalRows,
  listFiscalDocuments,
} from '../services/fiscal-document-list';
import { etaForDocument } from '../services/fiscal-document-eta';
import { hubFanout } from '../lib/platform-hub';
import logger from '../lib/logger';
import { parseInput } from '../lib/parse-input';
import { AppError } from '../middleware/error-handler';

/**
 * Fiscal documents (rulings MONEYB-1, MONEYB-4).
 *
 * Merchant (tenant router, mounted under `/stores` with tenantContext):
 *   GET /:storeId/fiscal-documents                      the Invoices page list
 *   GET /:storeId/fiscal-documents/:docId/html          a document as issued (print)
 *   GET /:storeId/orders/:orderId/fiscal-documents      an order's documents
 *
 * Super-admin (mounted under `/admin`):
 *   GET /fiscal-archive?from&to&cursor                  stores with archived documents + period totals / tax status, in pages
 *                                                       (`nextCursor`); `unreadable` = stores of this page that did not answer
 *   GET /fiscal-archive/:storeId?cursor&limit&docType&q&from&to[&summary=1]   a store's archive page (deleted ones too);
 *                                                       `summary=1` adds the store card for the current month
 *   GET /fiscal-archive/:storeId/:docId/html            one archived document
 *
 * Read-only by construction: documents are written only by the sale / refund /
 * store-deletion paths and are immutable in the database.
 */

const DOC_TYPES = [
  'tax_invoice',
  'receipt',
  'credit_note',
  'refund_receipt',
  'order_record',
  'billing_record',
] as const;

const listQuery = z.object({
  /** Opaque keyset cursor `[r:]<issued_at ISO>_<id>` from a previous page's `nextCursor` (`r:` = served from the retained copy). */
  cursor: z
    .string()
    .regex(/^(r:)?.+Z_[0-9a-f-]{36}$/i)
    .max(80)
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  docType: z.enum(DOC_TYPES).optional(),
  /** Search by document number (INV-000042) or the number of the document a credit note reverses. */
  q: z.string().trim().min(1).max(64).optional(),
  /** Issue-date range (ISO instants). */
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});
const periodQuery = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  /** `nextCursor` of the previous page of stores (`<created_at>_<store id>`). */
  cursor: z
    .string()
    .regex(/^\d{1,15}_[\w-]{1,64}$/)
    .optional(),
});
/** A live store's archive page: the Invoices filters plus `summary=1` (the store card). */
const archiveListQuery = listQuery.extend({ summary: z.enum(['1']).optional() });
/** Keyset list of a deleted store's archive: `cursor` is the previous page's `nextCursor`. */
const deletedArchiveListQuery = z.object({
  cursor: z
    .string()
    .regex(/^\d+:[\w-]+$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  docType: z.enum(DOC_TYPES).optional(),
  q: z.string().trim().min(1).max(64).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});
const localeQuery = z.object({ locale: z.enum(['ar', 'en']).optional() });
const UUID = z.string().uuid();

/**
 * A printable document is inert HTML: every dynamic value is escaped in the renderer, and the response
 * also forbids script (CSP), sniffing and caching, so stored data can never execute in the viewer's origin.
 */
// pq-allow(unused-export): test seam, imported by tests/unit/fiscal-document-html-xss.test.ts
export function sendFiscalHtml(res: Response, html: string): void {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'"
  );
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(html);
}

const merchant = [
  authenticate,
  authorize('store_admin', 'super_admin', 'staff'),
  requireStoreAccess,
];

export const fiscalDocumentRoutes = Router();

fiscalDocumentRoutes.get(
  '/:storeId/fiscal-documents',
  ...merchant,
  adminReadLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { storeId } = req.params;
      const q = parseInput(listQuery, req.query);
      const result = await FiscalDocumentService.list(storeId, q);
      res.json({ success: true, data: result });
    } catch (error) {
      next(error);
    }
  }
);

fiscalDocumentRoutes.get(
  '/:storeId/fiscal-documents/:docId/html',
  ...merchant,
  exportLimiter, // a document download: the heavy-read counter, not the page-load one
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const storeId = parseInput(UUID, req.params.storeId);
      const docId = parseInput(UUID, req.params.docId);
      const { locale } = parseInput(localeQuery, req.query);
      const doc = await FiscalDocumentService.getById(storeId, docId);
      const store = await prisma.store.findUnique({
        where: { id: storeId },
        select: { timezone: true, settings: true },
      });
      const lang =
        locale ??
        ((store?.settings as { defaultLanguage?: string } | null)?.defaultLanguage === 'en'
          ? 'en'
          : 'ar');
      const eta = await etaForDocument(storeId, doc);
      const shape = (store?.settings as { receiptBarcodeShape?: unknown } | null)
        ?.receiptBarcodeShape;
      await ensureBarcodeShapesForHtml(shape);
      sendFiscalHtml(
        res,
        renderFiscalDocumentHtml(doc, lang, store?.timezone || 'Africa/Cairo', shape, eta)
      );
    } catch (error) {
      next(error);
    }
  }
);

fiscalDocumentRoutes.get(
  '/:storeId/orders/:orderId/fiscal-documents',
  ...merchant,
  adminReadLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { storeId } = req.params;
      const orderId = parseInput(UUID, req.params.orderId);
      const documents = await FiscalDocumentService.documentsForOrder(storeId, orderId);
      res.json({ success: true, data: { documents } });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * A DELETED DO store (Ruling FISCAL-ARCHIVE-1): its directory row is retired, so the store DO can no longer be reached through
 * `storeDb`; its documents are read from the platform archive instead. null = the store is live (or has no archive): use the live path.
 */
async function deletedStoreArchive(storeId: string) {
  const r2 = archiveBucket();
  if (!r2 || !(await hubOnD1())) return null;
  if ((await hubStoresById([storeId])).length > 0) return null;
  const a = await loadArchive(r2, storeId);
  if (!a) throw new AppError(404, 'NOT_FOUND', 'No archived fiscal records for this store');
  return a;
}

const superAdmin = [authenticate, requireMfaEnrolled, authorize('super_admin')];

export const fiscalArchiveRoutes = Router();

/** The retained Postgres copy (SECURITY DEFINER), which still holds a deleted store's documents. */
function archiveRowsViaDefiner(userId: string, storeId: string) {
  return withUser(userId, () => fiscalArchive(storeId));
}

async function archiveDocument(userId: string, storeId: string, docId: string) {
  if (await hubOnD1()) return fiscalArchiveDocHub(storeId, docId);
  return (await archiveRowsViaDefiner(userId, storeId)).find(r => r.id === docId);
}

fiscalArchiveRoutes.get(
  '/fiscal-archive',
  ...superAdmin,
  exportLimiter, // a cross-store listing
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const q = parseInput(periodQuery, req.query);
      const period = {
        ...defaultPeriod(),
        ...(q.from ? { from: q.from } : {}),
        ...(q.to ? { to: q.to } : {}),
      };
      let stores: Array<{ storeId: string }>;
      let live: string[];
      let nextCursor: string | null = null;
      let unreadable = 0;
      if (await hubOnD1()) {
        const page = await fiscalArchiveStoresHub(q.cursor);
        const liveRows = page.stores;
        nextCursor = page.nextCursor;
        unreadable = page.unreadable;
        const r2 = archiveBucket();
        const archived: Awaited<ReturnType<typeof listArchivedStores>>['stores'] = [];
        let cursor: string | undefined;
        if (r2)
          do {
            const page = await listArchivedStores(r2, { cursor, limit: 1000 });
            archived.push(...page.stores);
            cursor = page.nextCursor ?? undefined;
          } while (cursor);
        const liveIds = new Set(liveRows.map(l => l.storeId));
        // A store that is live but has only archived documents is listed from its archive, on its own page.
        const empty = new Set(page.empty);
        const onlyArchived = archived
          .filter(a => empty.has(a.storeId))
          .map(a => ({ ...a, storeExists: true }));
        // Deleted stores come with the first page. An archived store that is live may only turn up on a later page, so the
        // directory is asked, not this page.
        const exists = new Set(
          q.cursor || !archived.length
            ? []
            : (await hubStoresById(archived.map(a => a.storeId))).map(s => s.id)
        );
        const deleted = q.cursor ? [] : archived.filter(a => !exists.has(a.storeId));
        stores = [...liveRows, ...onlyArchived, ...deleted];
        live = [...liveIds];
      } else {
        const rows = await withUser(req.user!.userId, () => fiscalArchiveStores());
        stores = rows;
        live = rows.filter(s => s.storeExists).map(s => s.storeId);
      }
      // Live stores get their period totals + tax / ETA status; a deleted store has no live tables, so null.
      // A live store whose totals fail stays on the list and is counted, so the screen says that something is missing.
      const summaries = new Map(
        (
          await hubFanout(
            live,
            id => fiscalStoreSummary(id, period),
            (id, err) => {
              unreadable++;
              logger.warn({ err, storeId: id }, '[FISCAL] archive summary failed');
            }
          )
        ).map(r => [r.storeId, r.value])
      );
      res.json({
        success: true,
        data: {
          stores: stores.map(s => ({ ...s, summary: summaries.get(s.storeId) ?? null })),
          nextCursor,
          unreadable,
          period,
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

fiscalArchiveRoutes.get(
  '/fiscal-archive/:storeId',
  ...superAdmin,
  adminReadLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const storeId = parseInput(UUID, req.params.storeId);
      const withSummary = req.query.summary === '1';
      const deleted = await deletedStoreArchive(storeId);
      if (deleted) {
        const q = parseInput(deletedArchiveListQuery, req.query);
        const { documents, nextCursor } = pageArchivedDocuments(deleted.documents, q);
        res.json({
          success: true,
          data: {
            documents: withArchivedEta(documents, deleted.eta ?? []).map(({ payload, ...d }) => ({
              ...d,
              orderNumber: (payload as { orderNumber?: string } | null)?.orderNumber ?? null,
            })),
            nextCursor,
            archive: {
              exportedAt: deleted.manifest.exportedAt,
              retainUntilMax: deleted.manifest.retainUntilMax,
              sha256: deleted.manifest.sha256,
            },
            // a deleted store has no live tables: no store card
            ...(withSummary ? { summary: null } : {}),
          },
        });
        return;
      }
      const { summary: _summary, ...f } = parseInput(archiveListQuery, req.query);
      // A live store: keyset query on its own tables (filters: type, number, issue date); the Postgres path pages the definer rows.
      // D1 hub: the live store DB first; when it cannot be read (a store deleted without an R2 archive, a DO read failure) the
      // retained hub rows are paged instead, the same rows the HTML viewer (archiveDocument) reads, so a retained 7-year archive
      // never lists empty or 500s while its documents still open.
      let result;
      if (await hubOnD1()) {
        try {
          result = await listFiscalDocuments(storeId, f);
        } catch (err) {
          if (err instanceof AppError && err.statusCode < 500) throw err;
          logger.warn(
            { err, storeId },
            '[FISCAL] live archive list failed; paging the retained hub rows'
          );
          result = await pageFiscalRows(storeId, await fiscalArchiveHub(storeId), f);
        }
      } else {
        result = await pageFiscalRows(
          storeId,
          await archiveRowsViaDefiner(req.user!.userId, storeId),
          f
        );
      }
      // The store card (current month).
      const summary = withSummary
        ? await fiscalStoreSummary(storeId, defaultPeriod()).catch(() => null)
        : undefined;
      res.json({ success: true, data: { ...result, ...(withSummary ? { summary } : {}) } });
    } catch (error) {
      next(error);
    }
  }
);

fiscalArchiveRoutes.get(
  '/fiscal-archive/:storeId/:docId/html',
  ...superAdmin,
  exportLimiter, // a document download
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const storeId = parseInput(UUID, req.params.storeId);
      const docId = parseInput(UUID, req.params.docId);
      const { locale } = parseInput(localeQuery, req.query);
      const deleted = await deletedStoreArchive(storeId);
      if (deleted) {
        const d = deleted.documents.find(r => r.id === docId);
        if (!d) throw new AppError(404, 'NOT_FOUND', 'Document not found');
        sendFiscalHtml(res, renderFiscalDocumentHtml(d, locale ?? 'ar'));
        return;
      }
      const doc = await archiveDocument(req.user!.userId, storeId, docId);
      if (!doc) throw new AppError(404, 'NOT_FOUND', 'Document not found');
      const eta = await etaForDocument(storeId, doc);
      sendFiscalHtml(
        res,
        renderFiscalDocumentHtml(doc, locale ?? 'ar', 'Africa/Cairo', undefined, eta)
      );
    } catch (error) {
      next(error);
    }
  }
);

/**
 * Backfill of DO stores deleted before the platform archive existed (Ruling FISCAL-ARCHIVE-1). Super-admin + MFA. Read-only unless
 * `?apply=1`; idempotent. Refuses anything that is not a retired DO store.
 */
fiscalArchiveRoutes.post(
  '/fiscal-archive/:storeId/backfill',
  ...superAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const storeId = parseInput(UUID, req.params.storeId);
      const result = await backfillOne(storeId, req.query.apply === '1');
      res.json({ success: true, data: result });
    } catch (error) {
      next(error);
    }
  }
);
