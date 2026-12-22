import { runBuyerKeyBackfill, MAX_BUDGET } from '../lib/wa/buyer-key-backfill';
import {
  runSaleJournalBackfill,
  SALE_BACKFILL_MAX_BUDGET,
} from '../lib/accounting/sale-journal-backfill';
import {
  runRefundJournalRepair,
  REFUND_REPAIR_MAX_BUDGET,
} from '../lib/accounting/refund-journal-repair';
import { backfillImageVariants } from '../services/image-variants.service';
import { runRefundExcessRepair } from '../lib/accounting/refund-excess-repair';
import { storeMoney } from '../lib/repo-factory';
import { featureService } from '../services/feature.service';
import { AppError } from '../middleware/error-handler';
import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod/v3';
import { authenticate, authorize } from '../middleware/auth';
import { requireMfaEnrolled } from '../middleware/require-mfa';
import { auditLog } from '../middleware/security';
import { parseInput } from '../lib/parse-input';
import { CI_HINT_FEATURES, allGates, setGate } from '../lib/ci/hints/gates';
import { decideInsight, listInsights } from '../services/ci-insights.service';
import { activationFunnel, listActivation } from '../services/ci-activation.service';

/**
 * Super-admin Customer Intelligence (CI-2 insights, CI-3 kill switches; Ruling CI-9, CI-10), mounted at
 * `/admin` BEFORE admin.routes.ts (its catch-all MFA gate would swallow these). Every route:
 * authenticate -> requireMfaEnrolled -> authorize('super_admin').
 *
 *   GET /admin/ci/insights?status=      findings over the k-anonymous cohort
 *   PUT /admin/ci/insights/:id          accept | dismiss (a person decides; nothing changes a default by itself)
 *   GET /admin/ci/gates                 kill switch per hint feature
 *   PUT /admin/ci/gates/:feature        close / reopen one
 *   GET /admin/ci/activation            per-store activation timeline, keyset-paged (Ruling ACT-1)
 *   GET /admin/ci/activation/funnel     count + median time per step over a signup date range
 */
const router = Router();
const superAdmin = [authenticate, requireMfaEnrolled, authorize('super_admin')];

const statusQuery = z.object({ status: z.enum(['new', 'accepted', 'dismissed']).optional() });
const decideBody = z.object({ status: z.enum(['accepted', 'dismissed']) }).strict();
const gateBody = z
  .object({ enabled: z.boolean(), reason: z.string().trim().max(200).optional() })
  .strict();

router.get(
  '/ci/insights',
  ...superAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { status } = parseInput(statusQuery, req.query);
      res.json({ success: true, data: { insights: await listInsights(status) } });
    } catch (e) {
      next(e);
    }
  }
);

router.put(
  '/ci/insights/:id',
  ...superAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = parseInput(z.string().uuid(), req.params.id);
      const { status } = parseInput(decideBody, req.body);
      const r = await decideInsight(id, status);
      await auditLog({
        action: 'ci.insight_decided',
        userId: req.user!.userId,
        resourceType: 'ci_insight',
        resourceId: id,
        details: { status },
        ip: req.ip,
        userAgent: req.headers['user-agent'],
      });
      res.json({ success: true, data: r });
    } catch (e) {
      next(e);
    }
  }
);

const activationQuery = z.object({
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});
const funnelQuery = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

router.get(
  '/ci/activation',
  ...superAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      res.json({
        success: true,
        data: await listActivation(parseInput(activationQuery, req.query)),
      });
    } catch (e) {
      next(e);
    }
  }
);

router.get(
  '/ci/activation/funnel',
  ...superAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { from, to } = parseInput(funnelQuery, req.query);
      const fromMs = Date.parse(`${from}T00:00:00Z`);
      const toMs = Date.parse(`${to}T23:59:59.999Z`);
      if (!(fromMs <= toMs) || toMs - fromMs > 366 * 86_400_000) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'from must not be after to, and the range is at most a year'
        );
      }
      res.json({ success: true, data: await activationFunnel({ fromMs, toMs }) });
    } catch (e) {
      next(e);
    }
  }
);

router.get('/ci/gates', ...superAdmin, async (_req: Request, res: Response, next: NextFunction) => {
  try {
    res.json({ success: true, data: { gates: await allGates() } });
  } catch (e) {
    next(e);
  }
});

router.put(
  '/ci/gates/:feature',
  ...superAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const feature = parseInput(z.enum(CI_HINT_FEATURES), req.params.feature);
      const { enabled, reason } = parseInput(gateBody, req.body);
      const gate = await setGate(feature, enabled, reason ?? null);
      await auditLog({
        action: 'ci.gate_changed',
        userId: req.user!.userId,
        resourceType: 'ci_gate',
        resourceId: feature,
        details: { enabled, reason: reason ?? null },
        ip: req.ip,
        userAgent: req.headers['user-agent'],
      });
      res.json({ success: true, data: { gate } });
    } catch (e) {
      next(e);
    }
  }
);

/**
 * One-off backfill of resized image variants for images uploaded before PREMIUM-2 (Ruling PREMIUM-2).
 * Resumable: call with the returned `nextCursor` until it is null, once per store.
 *   POST /admin/images/backfill-variants   { storeId, cursor?, limit?, dryRun? }
 */
const backfillBody = z
  .object({
    storeId: z.string().uuid(),
    cursor: z.string().max(2048).optional(),
    limit: z.number().int().min(1).max(50).optional(),
    dryRun: z.boolean().optional(),
  })
  .strict();

router.post(
  '/images/backfill-variants',
  ...superAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = parseInput(backfillBody, req.body);
      const r = await backfillImageVariants(body);
      await auditLog({
        action: 'images.variants_backfill',
        userId: req.user!.userId,
        resourceType: 'store',
        resourceId: body.storeId,
        details: { ...r, dryRun: !!body.dryRun },
        ip: req.ip,
        userAgent: req.headers['user-agent'],
      });
      res.json({ success: true, data: r });
    } catch (e) {
      next(e);
    }
  }
);

const buyerKeyBackfillBody = z
  .object({
    /** DEFAULT TRUE: nothing is written unless the caller says `dryRun: false`. */
    dryRun: z.boolean().default(true),
    cursor: z.string().max(2048).optional(),
    budget: z.number().int().min(1).max(MAX_BUDGET).optional(),
    storeId: z.string().uuid().optional(),
  })
  .strict();

// POST /admin/wa/buyer-key-backfill: stamp orders.buyer_key on orders that have a phone but no key (Ruling WA-BRIDGE-BIND-3), before
// WA_BRIDGE_REQUIRE_BUYER_PROOF=1. Idempotent, dry-run by default, resumable (`nextCursor`), skips gone stores.
router.post(
  '/wa/buyer-key-backfill',
  ...superAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = parseInput(buyerKeyBackfillBody, req.body);
      const secret = process.env.SUITE_BUYER_KEY_SECRET ?? '';
      if (secret.length < 32)
        throw new AppError(
          503,
          'BUYER_KEY_SECRET_MISSING',
          'SUITE_BUYER_KEY_SECRET is not set on this Worker'
        );
      const r = await runBuyerKeyBackfill({ ...body, secret });
      await auditLog({
        action: 'wa.buyer_key_backfill',
        userId: req.user!.userId,
        resourceType: 'platform',
        resourceId: body.storeId ?? 'all',
        details: {
          dryRun: r.dryRun,
          totals: r.totals,
          resumed: !!body.cursor,
          done: r.nextCursor === null,
        },
        ip: req.ip,
        userAgent: req.headers['user-agent'],
      });
      res.json({ success: true, data: r });
    } catch (e) {
      next(e);
    }
  }
);

const refundJournalRepairBody = z
  .object({
    /** DEFAULT TRUE: nothing is posted unless the caller says `dryRun: false`. */
    dryRun: z.boolean().default(true),
    cursor: z.string().max(2048).optional(),
    budget: z.number().int().min(1).max(REFUND_REPAIR_MAX_BUDGET).optional(),
    storeId: z.string().uuid().optional(),
  })
  .strict()
  .refine(b => b.dryRun || !!b.storeId, {
    message: 'storeId is required when dryRun is false (a write never spans stores)',
    path: ['storeId'],
  });

// POST /admin/accounting/refund-journal-repair: book the refund entry of completed cash/bank/manual refund returns that have none (the
// refund journal rolled back on workerd before the LIKE fix; the daily reconcile only counts them). Idempotent per refund key,
// dry-run by default, resumable, per-return failures counted in the result.
router.post(
  '/accounting/refund-journal-repair',
  ...superAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = parseInput(refundJournalRepairBody, req.body);
      const r = await runRefundJournalRepair(body);
      await auditLog({
        action: 'accounting.refund_journal_repair',
        userId: req.user!.userId,
        resourceType: 'platform',
        resourceId: body.storeId ?? 'all',
        details: {
          dryRun: r.dryRun,
          totals: r.totals,
          resumed: !!body.cursor,
          done: r.nextCursor === null,
        },
        ip: req.ip,
        userAgent: req.headers['user-agent'],
      });
      res.json({ success: true, data: r });
    } catch (e) {
      next(e);
    }
  }
);

const booksSelfCorrectBody = z.object({ storeId: z.string().uuid(), on: z.boolean() }).strict();

// POST /admin/accounting/books-self-correct: one store's switch (BOOKS-REPAIR-STEP1-1222). Every store starts off. On: the store itself
// posts the books entry of each NEW payment and refund. Off works at once and always; the queued jobs go on in both states.
router.post(
  '/accounting/books-self-correct',
  ...superAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { storeId, on } = parseInput(booksSelfCorrectBody, req.body);
      if (on && !(await featureService.isFeatureEnabled(storeId, 'accounting.basic')))
        throw new AppError(409, 'ACCOUNTING_OFF', 'The plan of this store has no books');
      const money = await storeMoney(storeId);
      if (!money) throw new AppError(404, 'STORE_NOT_FOUND', 'Store not found');
      const r = await money.booksSelfCorrect({ on });
      await auditLog({
        action: 'accounting.books_self_correct',
        userId: req.user!.userId,
        resourceType: 'store',
        resourceId: storeId,
        details: { on: r.on },
        ip: req.ip,
        userAgent: req.headers['user-agent'],
      });
      res.json({ success: true, data: r });
    } catch (e) {
      next(e);
    }
  }
);

const refundExcessRepairBody = z
  .object({
    /** DEFAULT TRUE: nothing is posted unless the caller says `dryRun: false`. */
    dryRun: z.boolean().default(true),
    storeId: z.string().uuid().optional(),
    orderId: z.string().uuid().optional(),
    /** A real run: the `digest` of each order in the dry run's answer, by order id. */
    digests: z.record(z.string().uuid(), z.string().regex(/^[0-9a-f]{16}$/)).optional(),
  })
  .strict()
  .refine(b => b.dryRun || !!b.storeId, {
    message: 'storeId is required when dryRun is false (a write never spans stores)',
    path: ['storeId'],
  })
  .refine(b => b.dryRun || !!b.digests, {
    message: 'a real run needs the digests its dry run returned',
    path: ['digests'],
  });

// POST /admin/accounting/refund-excess-repair: re-book what a whole-sale reversal took beyond the refunds, as one `<orderId>:correction`
// entry per order (the daily excess check subtracts it). Never edits a ledger row. Dry-run by default, idempotent, audit-logged.
router.post(
  '/accounting/refund-excess-repair',
  ...superAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = parseInput(refundExcessRepairBody, req.body);
      const r = await runRefundExcessRepair(body);
      await auditLog({
        action: 'accounting.refund_excess_repair',
        userId: req.user!.userId,
        resourceType: 'platform',
        resourceId: body.storeId ?? 'all',
        details: { dryRun: r.dryRun, orderId: body.orderId ?? null, totals: r.totals },
        ip: req.ip,
        userAgent: req.headers['user-agent'],
      });
      res.json({ success: true, data: r });
    } catch (e) {
      next(e);
    }
  }
);

const saleJournalBackfillBody = z
  .object({
    /** DEFAULT TRUE: nothing is posted unless the caller says `dryRun: false`. */
    dryRun: z.boolean().default(true),
    cursor: z.string().max(2048).optional(),
    budget: z.number().int().min(1).max(SALE_BACKFILL_MAX_BUDGET).optional(),
    storeId: z.string().uuid().optional(),
  })
  .strict();

// POST /admin/accounting/sale-journal-backfill: post the missing GL sale entry for PAID orders that never got one (COD "Mark paid" lost its
// order/created event on a Worker). Journal only: never re-sends order/created (no email/push). Idempotent, dry-run by default, resumable.
router.post(
  '/accounting/sale-journal-backfill',
  ...superAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = parseInput(saleJournalBackfillBody, req.body);
      const r = await runSaleJournalBackfill(body);
      await auditLog({
        action: 'accounting.sale_journal_backfill',
        userId: req.user!.userId,
        resourceType: 'platform',
        resourceId: body.storeId ?? 'all',
        details: {
          dryRun: r.dryRun,
          totals: r.totals,
          resumed: !!body.cursor,
          done: r.nextCursor === null,
        },
        ip: req.ip,
        userAgent: req.headers['user-agent'],
      });
      res.json({ success: true, data: r });
    } catch (e) {
      next(e);
    }
  }
);

export default router;
