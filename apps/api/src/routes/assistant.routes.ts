/**
 * The Ebda assistant (Smart Layer, Phase A: read-only "how do I").
 *
 * `/stores/:storeId/assistant/*`: any member of the store (owner or staff; `requireStoreAccess` decides membership), never the shopper API.
 * The model call is slow, so this router is mounted behind `aiRouteContext` (store scope for POST, request transaction for GET; no
 * transaction is held across a model call). `ctx.role` is the caller's own store role, so a tool can only answer what that role may read.
 * `/admin/assistant/*`: the rollout switches, super admin only.
 */
import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod/v3';
import {
  BUDGET,
  applyPreview,
  buildSystemPrompt,
  checkAdapterContract,
  computeReleaseId,
  confirmApproval,
  issueApproval,
  rejectApproval,
  runTurn,
  undoApplied,
  UNDO_WINDOW_MS,
  type ApprovalToken,
  type PreviewCard,
  type SmartLayerAdapter,
  type TurnCtx,
} from '@ebda/shared/smart-layer';
import { authenticate, authorize, rejectImpersonated } from '../middleware/auth';
import { requireMfaEnrolled, requireRecentLogin } from '../middleware/require-mfa';
import { readAuditByResource } from '../lib/audit-read';
import { requireStoreAccess } from '../middleware/store-access';
import {
  adminReadLimiter,
  assistantActionLimiter,
  auditLog,
  writeLimiter,
} from '../middleware/security';
import { AppError } from '../middleware/error-handler';
import { storeSmartLayer } from '../lib/repo-factory';
import logger from '../lib/logger';
import { MerchantForbidden } from '../mcp/run-as-merchant';
import { gateOf, needsStepUp } from '../smart-layer/tools/kit';
import { hasRecentLogin, stepUpAppError, type SessionTurnCtx } from '../smart-layer/step-up';
import { getAuthUser } from '../utils/store-helpers';
import { StoreService } from '../services/store.service';
import { turnText, withMerchantWords } from '../smart-layer/follow-up';
import { dropStrayPointer, tidyDanglingLeadIn } from '../smart-layer/tidy-segments';
import { cfWaitUntil } from '../cf/bindings';
import { storeAdapter, type StoreAdapterDeps } from '../smart-layer/adapter';
import { withOffChangeNote } from '../smart-layer/off-change-note';
import { fillCancelChip } from '../smart-layer/cancel-chip';
import { reportToolEvent } from '../smart-layer/tool-events';
import { loadStoreRegistry } from '../smart-layer/registry';
import {
  capSegments,
  openTurnMeter,
  unrecordedOutput,
  type TurnMeter,
} from '../smart-layer/token-budget';
import { recordUsage } from '../services/ai.service';
import {
  FLAG,
  assistantState,
  readPlatformFlags,
  setPlatformFlag,
  storeControls,
  storeModeOf,
} from '../smart-layer/controls';

const turnBody = z
  .object({
    conversationId: z.string().uuid(),
    text: z.string().min(1).max(BUDGET.inputChars),
    locale: z.enum(['ar', 'en']),
  })
  .strict();
const feedbackBody = z
  .object({ turnId: z.string().uuid(), thumb: z.enum(['up', 'down']) })
  .strict();
const modeBody = z.object({ mode: z.enum(['off', 'answer-only', 'suggest', 'act']) }).strict();
const flagsBody = z
  .object({
    global: z
      .object({
        kill: z.boolean().optional(),
        mode: z.enum(['off', 'answer-only', 'suggest', 'act']).optional(),
        shadow: z.boolean().optional(),
      })
      .strict()
      .optional(),
    product: z.object({ kill: z.boolean() }).strict().optional(),
    killedTools: z.array(z.string().min(1).max(64)).max(100).optional(),
  })
  .strict();

// Once per isolate: the tool list must agree with the capability registry (a weaker policy or a non-live capability fails loud, here and in the tests),
// and the release id (prompt + tools + models + budget) is computed.
/** Test seam (like `configureAgent` in Chat): a scripted model binding, a fake help index, scripted tool reads. Production never sets it. */
let override: Partial<Omit<StoreAdapterDeps, 'storeId'>> = {};
// pq-allow(unused-export): test seam, imported by tests/unit/assistant-route.test.ts and assistant-eval.test.ts
export function configureAssistant(o: typeof override): typeof override {
  const previous = override;
  override = o;
  return previous;
}
/** `<user>:<client id>`: one history per (store, user, conversation). The engine loads turns by conversation id alone, so a client-chosen id can never open (or plant text in) another member's history. */
const ownConversation = (userId: string, conversationId: string): string =>
  `${userId}:${conversationId}`;
/** The kill switch and the rollout mode bind EVERY assistant route, not only the turn: with the assistant off nothing is written to or read from the journal. */
async function assertOn(storeId: string): Promise<void> {
  if ((await storeControls(storeId, override.controls)).mode === 'off')
    throw new AppError(403, 'ASSISTANT_OFF', 'The assistant is not turned on for this store');
}
let contractChecked = false;
// the settled id, never the promise: a promise made by one request cannot be awaited by a later one (EBDA-API-2H)
let releaseId: string | undefined;

/** `adapter` knows only the changes that are on; `forUndo` knows every change tool and is used for undo alone (smart-layer/proven-changes.ts). */
type Engine = { adapter: SmartLayerAdapter; forUndo: SmartLayerAdapter; ctx: SessionTurnCtx };

/** Builds the adapter + the turn context for ONE request: the membership-checked store, the caller's own id and store role, the release id. */
async function engineFor(
  req: Request,
  locale: 'ar' | 'en',
  conversationId: string,
  onFallback?: () => void,
  meter?: TurnMeter,
  onCancelChip?: (orderId: string) => void
): Promise<Engine> {
  const storeId = req.params.storeId!;
  const user = getAuthUser(req);
  // The journal lives on the store's own Durable Object: a store not on its DO has no assistant (503, never a fallback).
  await storeSmartLayer(storeId);
  // The registry is its own Worker module (not in worker.js): load it before the sync adapter reads it; a failed load is a 500, never an empty tool list.
  await loadStoreRegistry();
  const deps = { storeId, locale, onFallback, meter, onCancelChip, ...override };
  const adapter = storeAdapter(deps);
  const forUndo = storeAdapter({ ...deps, undoing: true });
  if (!contractChecked) {
    const problems = checkAdapterContract(forUndo);
    if (problems.length) throw new Error(`assistant adapter contract: ${problems.join('; ')}`);
    contractChecked = true;
  }
  releaseId ??= await computeReleaseId({
    systemPrompt: buildSystemPrompt('ar'),
    tools: adapter.tools(),
    models: adapter.models,
    budget: BUDGET,
  });
  return {
    adapter,
    forUndo,
    ctx: {
      product: 'store',
      storeId,
      userId: user.userId,
      role: user.role,
      locale,
      now: Date.now(),
      conversationId,
      releaseId,
      authTime: (req as Request & { accountsAuthTime?: number }).accountsAuthTime,
    },
  };
}
/** The approval ids and one-time tokens of confirm cards, handed to the browser OUT OF BAND: never inside a card, a turn row, an audit row or a model request. */
const approvalsOut = (t: ApprovalToken[]) =>
  t.map(({ approvalId, token }) => ({ approvalId, token }));
/** A re-preview card that now needs the merchant's explicit confirmation gets its approval here (the engine issues it for turns, not for a stale re-preview). */
async function approvalForCard(
  adapter: SmartLayerAdapter,
  ctx: TurnCtx,
  card: PreviewCard,
  tokens: ApprovalToken[]
): Promise<PreviewCard> {
  if (card.policy !== 'confirm' || card.approvalId) return card;
  const rec = await adapter.storage.getPreview(ctx.storeId, card.previewId);
  if (!rec) return card;
  const issued = await issueApproval(adapter, ctx, rec);
  tokens.push({ approvalId: issued.approvalId, previewId: rec.id, token: issued.token });
  return { ...card, approvalId: issued.approvalId };
}
const ACTION_HTTP: Record<string, [number, string]> = {
  mode: [409, 'ASSISTANT_MODE'],
  killed: [409, 'ASSISTANT_OFF'],
  switched_off: [409, 'ASSISTANT_CHANGE_OFF'],
  forbidden: [403, 'FORBIDDEN'],
  failed: [502, 'APPLY_FAILED'],
  not_found: [404, 'NOT_FOUND'],
  expired: [410, 'EXPIRED'],
  needs_confirm: [409, 'NEEDS_CONFIRM'],
  irreversible: [409, 'IRREVERSIBLE'],
  used: [409, 'APPROVAL_USED'],
  mismatch: [409, 'APPROVAL_MISMATCH'],
  missing: [404, 'NOT_FOUND'],
  not_pending: [409, 'NOT_PENDING'],
};
const actionError = (status: string): AppError => {
  const [code, name] = ACTION_HTTP[status] ?? [500, 'ACTION_FAILED'];
  return new AppError(code, name, `The assistant action ended: ${status}`);
};
/**
 * The adapter a stored card is applied with. Only a card the UNDO route made (the engine stamps its turn id 'undo'; a turn's own id is a random uuid and no request
 * field reaches it) may use a change tool that is off. Any other card of such a tool, also one made before it was switched off, is refused.
 */
async function adapterForCard(
  { adapter, forUndo, ctx }: Engine,
  previewId: string | undefined
): Promise<SmartLayerAdapter> {
  const pv = previewId ? await adapter.storage.getPreview(ctx.storeId, previewId) : null;
  if (!pv || pv.userId !== ctx.userId) return adapter;
  if (pv.turnId === 'undo') return forUndo;
  if (!adapter.tools().some(t => t.name === pv.tool)) throw actionError('switched_off');
  return adapter;
}
const actionBody = z.object({ locale: z.enum(['ar', 'en']).default('ar') }).strict();

export const assistantRoutes = Router({ mergeParams: true });
// Merchant roles only (a shopper's token never reaches this surface), then membership of THIS store.
// An impersonated (support "act as merchant") session is refused on EVERY assistant route, exactly like the admin routes it stands in for (ruling FP-3):
// the impersonation token carries the merchant's role, so the super-admin refusal in `assertMerchantMay` never fires for it, and the assistant can
// otherwise confirm refunds, plan changes, deletions and customer messages on the merchant's behalf. Looking is allowed on the admin screens; the assistant
// is a way to ACT, so it is closed to those sessions entirely (status included: the panel simply does not appear).
assistantRoutes.use(
  authenticate,
  rejectImpersonated,
  authorize('store_admin', 'staff', 'super_admin'),
  requireStoreAccess
);

// Whether the panel should be offered at all: the same decision the turn route makes (a mode other than off after the kill switches, the store's own
// AI switch included). A fail-closed read is simply false.
assistantRoutes.get('/status', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const st = await assistantState(req.params.storeId!, override.controls);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({
      success: true,
      data: { enabled: st.enabled, mode: st.controls.mode, reason: st.reason },
    });
  } catch (err) {
    next(err);
  }
});

assistantRoutes.post(
  '/turn',
  writeLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    let releaseReservation: () => void = () => undefined;
    // Attached FIRST, before anything slow: a client that leaves at any point stops further model calls (it does not free the reservation: the turn
    // may still be making calls and writing usage).
    let clientGone = false;
    let abortMeter: () => void = () => undefined;
    res.once('close', () => {
      if (res.writableEnded) return;
      clientGone = true;
      abortMeter();
    });
    try {
      const body = turnBody.parse(req.body);
      let failed = false;
      // the one cancellable order the guard kept a cancel chip for (cancel-chip.ts); the chip's screen path is filled with it below
      let cancelChipOrder: string | undefined;
      const conversation = ownConversation(getAuthUser(req).userId, body.conversationId);
      // "and yesterday?" goes to the engine with the question it continues; the language follows the question, not the admin UI (ASSISTANT-LANG-1).
      const turn = await turnText(body.text, body.locale, async () => {
        await assertOn(req.params.storeId!);
        const call = await storeSmartLayer(req.params.storeId!);
        return (await call('loadTurns', [req.params.storeId, conversation, 12])) as never;
      });
      // `forUndo` is main's: the undo journal keeps the tools as the merchant saw them, not the joined text's.
      // COST-LIMITS-1216: the day's output-token budget, read once; every model call of the turn asks the meter first (ai-guard.ts runInTime).
      const meter = await openTurnMeter(req.params.storeId!);
      if (clientGone) meter.abort(); // the client left before the meter existed
      abortMeter = () => meter.abort();
      // The turn's share of the shared reservation is given back when the TURN is over and its usage rows are written (not when the client leaves:
      // the turn keeps making model calls after a disconnect), on every path out of this handler. A client that goes away stops further model calls.
      // If the Worker dies first the slice expires with its time bucket (turn-reservation.ts).
      let released = false;
      releaseReservation = () => {
        if (released) return;
        released = true;
        cfWaitUntil(meter.release());
      };
      const { adapter, forUndo, ctx } = await engineFor(
        req,
        turn.locale,
        conversation,
        () => {
          failed = true;
        },
        meter,
        id => {
          cancelChipOrder = id;
        }
      );
      if (meter.exhausted) {
        releaseReservation(); // no model call will be made: nothing to keep reserved
        // Already at the cap: no model call at all, a friendly message. The storefront and the other AI features are unaffected.
        res.setHeader('Cache-Control', 'private, no-store');
        res.json({
          success: true,
          data: {
            status: 'limited',
            segments: capSegments(ctx.locale, meter.refusalKind ?? 'tokens'),
            previews: [],
            turnId: crypto.randomUUID(),
            approvals: [],
            strict: false,
          },
        });
        return;
      }
      const approvals: ApprovalToken[] = [];
      // Where the time goes: the milliseconds each engine stage took (stage names and numbers only, never a message), one log line per turn.
      const stages: Array<[string, number]> = [];
      let mark = Date.now();
      let current = 'start';
      let engineUsage: { outputTokens: number; modelCalls: number } | undefined;
      const result = await runTurn(
        turn.text === body.text ? adapter : withMerchantWords(adapter, body.text),
        ctx,
        { text: turn.text },
        {
          onApprovalToken: t => approvals.push(t),
          onToolEvent: reportToolEvent,
          stageHook: name => {
            const now = Date.now();
            stages.push([current, now - mark]);
            mark = now;
            current = name;
          },
        }
      )
        .then(r => {
          engineUsage = r.usage;
          return r;
        })
        .finally(async () => {
          // Calls that threw or timed out were charged a flat amount by the meter and are recorded here (the engine records only answers it got),
          // so a failing turn still counts toward the day's budget.
          if (meter.failedTokens > 0)
            await recordUsage(req.params.storeId!, 'assistant', 0, meter.failedTokens, false, {
              model: 'failed-call',
            }).catch(() => undefined);
          // The scope classifier's tokens (and any billed call the engine did not count) are recorded here too.
          const missing = unrecordedOutput(meter, engineUsage);
          if (missing > 0)
            await recordUsage(req.params.storeId!, 'assistant', 0, missing, false, {
              model: 'uncounted-call',
            }).catch(() => undefined);
          // the usage is in the ledger now: only then does the turn give its reserved slice back
          releaseReservation();
        });
      stages.push([current, Date.now() - mark]);
      const on = new Set(adapter.tools().map(t => t.name));
      const noted = withOffChangeNote(
        result,
        body.text,
        ctx.locale,
        forUndo.tools(),
        n => on.has(n),
        adapter.registry()
      );
      // A call was refused mid-turn (the budget ran out, or the turn used its call cap): the merchant sees the friendly sentence for THAT limit (the day, or
      // the turn's steps), not the engine's generic failure. A finished answer is never replaced; a turn that holds a change card keeps it and gets the sentence after it.
      const cap =
        meter.capHit && !meter.hasAnswer
          ? capSegments(ctx.locale, meter.capKind ?? 'tokens')
          : null;
      const r =
        cap && noted.previews.length
          ? {
              ...noted,
              segments: [...noted.segments, { kind: 'text' as const, text: '\n\n' }, ...cap],
            }
          : cap
            ? { ...noted, status: 'limited' as const, segments: cap }
            : noted;
      logger.info(
        {
          event: 'assistant_turn_timing',
          stages: Object.fromEntries(stages.filter(([, ms]) => ms > 0)),
          totalMs: stages.reduce((n, [, ms]) => n + ms, 0),
          ...(failed ? { outcome: 'failed' } : {}),
        },
        'assistant_turn_timing'
      );
      if (ctx.stepUpRefused) throw stepUpAppError(); // a step-up tool refused a stale sign-in: same 403 the HTTP twins give, the admin re-logs in
      res.setHeader('Cache-Control', 'private, no-store');
      res.json({
        success: true,
        data: {
          // an answer that is only the "could not answer" sentence is a failed turn, not an answered one
          status: failed && r.status === 'answered' ? 'limited' : r.status,
          segments: tidyDanglingLeadIn(
            dropStrayPointer(fillCancelChip(r.segments, cancelChipOrder), turn.text)
          ),
          previews: r.previews,
          turnId: r.turnId,
          approvals: approvalsOut(approvals),
          // the panel shows New chat next to the fixed sentence; a field the route does not copy is a field the screen never sees
          strict: r.strict === true,
        },
      });
    } catch (err) {
      releaseReservation(); // a failure before or after the engine ran (a no-op once already given back)
      next(err);
    }
  }
);

// Only the caller's own turns: a conversation id is chosen by the client, so it never opens another member's chat.
assistantRoutes.get(
  '/conversations/:conversationId',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = z.string().uuid().parse(req.params.conversationId);
      await assertOn(req.params.storeId!);
      const call = await storeSmartLayer(req.params.storeId!);
      const me = getAuthUser(req).userId;
      const turns = (await call('loadTurns', [
        req.params.storeId,
        ownConversation(me, id),
        40,
      ])) as Array<{
        id: string;
        userId: string;
        role: string;
        maskedText: string;
        at: number;
      }>;
      res.setHeader('Cache-Control', 'private, no-store');
      res.json({
        success: true,
        data: {
          items: turns
            .filter(t => t.userId === me)
            .map(t => ({ id: t.id, role: t.role, text: t.maskedText, at: t.at })),
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

assistantRoutes.post(
  '/feedback',
  writeLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = feedbackBody.parse(req.body);
      const storeId = req.params.storeId!;
      const userId = getAuthUser(req).userId;
      await assertOn(storeId);
      const call = await storeSmartLayer(storeId);
      // A person rates a handful of answers a minute; more is a script filling the journal for 90 days.
      if (
        ((await call('bump', [`fbrate:${storeId}:${userId}`, 60_000, Date.now()])) as number) > 30
      )
        throw new AppError(429, 'RATE_LIMITED', 'Too many ratings, try again in a minute');
      // Only an answer THIS person received, once: another member's turn id or an invented one is a plain 404.
      const st = (await call('turnState', [storeId, userId, body.turnId])) as {
        own: boolean;
        rated: boolean;
      };
      if (!st.own) throw new AppError(404, 'NOT_FOUND', 'Turn not found');
      if (!st.rated)
        await call('appendAudit', [
          {
            id: crypto.randomUUID(),
            storeId,
            userId,
            turnId: body.turnId,
            at: Date.now(),
            releaseId: 'feedback',
            maskedPrompt: '',
            maskedOutput: '',
            rails: { thumb: body.thumb },
            toolsOffered: [],
            toolCalls: [],
            outcome: 'answered',
            inputTokens: 0,
            outputTokens: 0,
            model: 'none',
          },
        ]);
      res.json({ success: true, data: { ok: true } });
    } catch (err) {
      next(err);
    }
  }
);

/** The undo window of an applied change: 0 (no undo offered) when the change was recorded without an inverse. */
async function undoUntilFor(
  adapter: Awaited<ReturnType<typeof engineFor>>['adapter'],
  storeId: string,
  appliedId: string,
  until: number
): Promise<number> {
  const rec = await adapter.storage.getApplied(storeId, appliedId);
  return rec && rec.inverse ? until : 0;
}

// Apply a preview card: the engine re-reads the controls, re-previews and checks the etag, then applies (a changed etag returns the NEW card instead).
// Confirm-class cards never apply here: they need the approval route (C2).
assistantRoutes.post(
  '/previews/:previewId/apply',
  writeLimiter,
  assistantActionLimiter, // per-user limiter CodeQL recognises (these handlers authorize)
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const previewId = z.string().uuid().parse(req.params.previewId);
      const { locale } = actionBody.parse(req.body ?? {});
      const storeId = req.params.storeId!;
      await assertOn(storeId);
      const engine = await engineFor(
        req,
        locale,
        ownConversation(getAuthUser(req).userId, 'action')
      );
      const { ctx } = engine;
      const adapter = await adapterForCard(engine, previewId);
      const pv = await adapter.storage.getPreview(storeId, previewId);
      const pvTool = pv ? adapter.tools().find(t => t.name === pv.tool) : undefined;
      if (pvTool && needsStepUp(pvTool) && !hasRecentLogin(ctx)) throw stepUpAppError();
      const out = await applyPreview(adapter, ctx, previewId);
      res.setHeader('Cache-Control', 'private, no-store');
      if (out.status === 'applied')
        return void res.json({
          success: true,
          data: {
            status: 'applied',
            appliedId: out.appliedId,
            undoUntil: await undoUntilFor(adapter, storeId, out.appliedId, out.undoUntil),
          },
        });
      if (out.status === 'stale') {
        const tokens: ApprovalToken[] = [];
        const card = await approvalForCard(adapter, ctx, out.card, tokens);
        return void res.json({
          success: true,
          data: { status: 'stale', card, approvals: approvalsOut(tokens) },
        });
      }
      throw actionError(out.status);
    } catch (err) {
      next(err);
    }
  }
);

// What this person changed with the assistant in the last 24 hours, for the panel's "recent changes" list (the Undo button used to live only in the chat
// that made the change). Only this store and only this user's own journal rows (the same owner check `undoApplied` makes), only changes whose undo tool
// this person may still run, and `undoUntil` is 0 for a change that has no undo. It carries what the card showed (summary + rows), never the stored
// arguments or the inverse. Undo itself is the route below: same permissions, same "changed by hand since" card.
assistantRoutes.get(
  '/applied',
  adminReadLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const storeId = req.params.storeId!;
      await assertOn(storeId);
      const me = getAuthUser(req).userId;
      const { forUndo: adapter, ctx } = await engineFor(req, 'ar', ownConversation(me, 'action'));
      const call = await storeSmartLayer(storeId);
      const rows = (await call('listApplied', [
        storeId,
        me,
        ctx.now - UNDO_WINDOW_MS,
        30,
      ])) as Array<{
        appliedId: string;
        tool: string;
        appliedAt: number;
        undoneAt: number | null;
        undo: string;
        hasInverse: boolean;
        inverseTool: string | null;
        summary: unknown;
        rows: unknown;
      }>;
      const tools = adapter.tools();
      const items: Array<{
        appliedId: string;
        appliedAt: number;
        undoUntil: number;
        summary: unknown;
        rows: unknown;
      }> = [];
      for (const r of rows) {
        if (r.undoneAt !== null) continue; // already put back: nothing left to show or press
        const undoable = r.hasInverse && r.undo !== 'none' && r.undo !== 'irreversible';
        // The person's rights AS THEY ARE NOW (a role can change inside the 24 h), for EVERY row: first the tool that made the change, so a change
        // nobody can undo stays hidden from someone whose role was lowered; then, when there is an undo button, the undo tool.
        const madeBy = tools.find(t => t.name === r.tool);
        if (!madeBy) continue; // the tool that made it is gone: we cannot say who may see it
        const checks = [madeBy];
        if (undoable) {
          const undoTool = tools.find(t => t.name === r.inverseTool);
          if (!undoTool) continue; // its undo tool is gone: no button to offer
          checks.push(undoTool);
        }
        let allowed = true;
        for (const tool of checks) {
          try {
            await gateOf(tool)?.(ctx);
          } catch (err) {
            if (err instanceof MerchantForbidden) {
              allowed = false;
              break;
            }
            throw err;
          }
        }
        if (!allowed) continue;
        items.push({
          appliedId: r.appliedId,
          appliedAt: r.appliedAt,
          undoUntil: undoable ? r.appliedAt + UNDO_WINDOW_MS : 0,
          summary: r.summary,
          rows: r.rows,
        });
      }
      res.setHeader('Cache-Control', 'private, no-store');
      res.json({ success: true, data: { items, now: ctx.now } });
    } catch (err) {
      next(err);
    }
  }
);

// Undo what the assistant applied (24 h). Changed since (the merchant edited it by hand) -> the card of what undo WOULD do, nothing written.
assistantRoutes.post(
  '/applied/:appliedId/undo',
  writeLimiter,
  assistantActionLimiter, // per-user limiter CodeQL recognises (these handlers authorize)
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const appliedId = z.string().uuid().parse(req.params.appliedId);
      const { locale } = actionBody.parse(req.body ?? {});
      const storeId = req.params.storeId!;
      await assertOn(storeId);
      const { forUndo: adapter, ctx } = await engineFor(
        req,
        locale,
        ownConversation(getAuthUser(req).userId, 'action')
      );
      const rec = await adapter.storage.getApplied(storeId, appliedId);
      const undoTool = rec
        ? adapter.tools().find(t => t.name === (rec.inverse?.tool ?? rec.tool))
        : undefined;
      if (undoTool && needsStepUp(undoTool) && !hasRecentLogin(ctx)) throw stepUpAppError();
      const tokens: ApprovalToken[] = [];
      const out = await undoApplied(adapter, ctx, appliedId, {
        onApprovalToken: t => tokens.push(t),
      });
      res.setHeader('Cache-Control', 'private, no-store');
      if (out.status === 'undone')
        return void res.json({ success: true, data: { status: 'undone' } });
      if (out.status === 'stale' || out.status === 'needs_confirm')
        return void res.json({
          success: true,
          data: {
            status: out.status,
            card: await approvalForCard(adapter, ctx, out.card, tokens),
            approvals: approvalsOut(tokens),
          },
        });
      throw actionError(out.status);
    } catch (err) {
      next(err);
    }
  }
);

const confirmBody = z
  .object({ token: z.string().min(20).max(200), locale: z.enum(['ar', 'en']).default('ar') })
  .strict();
const rejectBody = z
  .object({ reason: z.string().max(200).optional(), locale: z.enum(['ar', 'en']).default('ar') })
  .strict();

// The ONLY door a confirm-class change goes through: the merchant presses the button in the UI and it calls this route with the one-time token it was
// handed out of band. No tool, no model text and no typed "yes" can reach it. Single use, bound to the exact previewed payload, 15 minutes.
assistantRoutes.post(
  '/approvals/:approvalId/confirm',
  writeLimiter,
  assistantActionLimiter, // per-user limiter CodeQL recognises (these handlers authorize)
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const approvalId = z.string().uuid().parse(req.params.approvalId);
      const body = confirmBody.parse(req.body);
      const storeId = req.params.storeId!;
      await assertOn(storeId);
      const engine = await engineFor(
        req,
        body.locale,
        ownConversation(getAuthUser(req).userId, 'action')
      );
      const { ctx } = engine;
      // Re-check the merchant's own permission NOW (a role can change between the card and the press): a refusal burns the approval and is logged.
      const appr = await engine.adapter.storage.getApproval(storeId, approvalId);
      const adapter = await adapterForCard(engine, appr?.previewId);
      const pv = appr ? await adapter.storage.getPreview(storeId, appr.previewId) : null;
      const tool = pv ? adapter.tools().find(t => t.name === pv.tool) : undefined;
      const gate = tool ? gateOf(tool) : undefined;
      if (appr && pv && gate && appr.userId === ctx.userId) {
        try {
          await gate(ctx);
        } catch (err) {
          if (!(err instanceof MerchantForbidden)) throw err;
          await adapter.storage.closeApproval(storeId, approvalId, 'rejected');
          await adapter.storage.recordDecision({
            approvalId,
            storeId,
            decider: ctx.userId,
            decision: 'rejected:permission',
            reason: 'role no longer allows this change',
            at: ctx.now,
          });
          throw actionError('forbidden');
        }
      }
      if (tool && needsStepUp(tool) && !hasRecentLogin(ctx)) throw stepUpAppError(); // before the approval is touched: sign in again, then press again
      const tokens: ApprovalToken[] = [];
      const out = await confirmApproval(adapter, ctx, approvalId, body.token, {
        onApprovalToken: t => tokens.push(t),
      });
      res.setHeader('Cache-Control', 'private, no-store');
      if (out.status === 'applied')
        return void res.json({
          success: true,
          data: {
            status: 'applied',
            appliedId: out.appliedId,
            undoUntil: await undoUntilFor(
              adapter,
              storeId,
              out.appliedId,
              ctx.now + UNDO_WINDOW_MS
            ),
          },
        });
      if (out.status === 'stale')
        return void res.json({
          success: true,
          data: { status: 'stale', card: out.card, approvals: approvalsOut(tokens) },
        });
      throw out.status === 'expired' ? actionError('expired') : actionError(out.status);
    } catch (err) {
      next(err);
    }
  }
);

assistantRoutes.post(
  '/approvals/:approvalId/reject',
  writeLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const approvalId = z.string().uuid().parse(req.params.approvalId);
      const body = rejectBody.parse(req.body ?? {});
      await assertOn(req.params.storeId!);
      const { adapter, ctx } = await engineFor(
        req,
        body.locale,
        ownConversation(getAuthUser(req).userId, 'action')
      );
      const out = await rejectApproval(adapter, ctx, approvalId, body.reason);
      if (out.status !== 'rejected')
        throw actionError(
          out.status === 'missing'
            ? 'missing'
            : out.status === 'forbidden'
              ? 'forbidden'
              : 'not_pending'
        );
      res.setHeader('Cache-Control', 'private, no-store');
      res.json({ success: true, data: { status: 'rejected' } });
    } catch (err) {
      next(err);
    }
  }
);

// ---- Rollout switches: super admin only; the platform ones live in D1 so they change without a deploy -------------------------------------
export const assistantAdminRoutes = Router();
// The same chain as every other super-admin router: session, MFA enrolment, role. These switches are the global kill and the rollout stages.
assistantAdminRoutes.use(authenticate, requireMfaEnrolled, authorize('super_admin'));

assistantAdminRoutes.get('/flags', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ success: true, data: await readPlatformFlags() });
  } catch (err) {
    next(err);
  }
});

// Step-up: the global kill, the rollout mode and the killed tools change what EVERY merchant's assistant may do. A stale session (older than the
// step-up window) is refused 403 STEP_UP_REQUIRED; the admin panel asks for a fresh confirmation in place and retries (lib/step-up.ts).
assistantAdminRoutes.put(
  '/flags',
  authorize('super_admin'), // already on the router; repeated so the step-up never runs before a role check (tests/unit/step-up-guarded-routes.test.ts)
  writeLimiter,
  requireRecentLogin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const b = flagsBody.parse(req.body);
      if (b.global) await setPlatformFlag(FLAG.global, b.global);
      if (b.product) await setPlatformFlag(FLAG.product, b.product);
      if (b.killedTools) await setPlatformFlag(FLAG.tools, b.killedTools);
      await auditLog({
        action: 'assistant.flags',
        userId: getAuthUser(req).userId,
        resourceType: 'platform',
        resourceId: 'assistant',
        ip: req.ip,
        userAgent: req.get('user-agent'),
        details: b,
      });
      res.json({ success: true, data: await readPlatformFlags() });
    } catch (err) {
      next(err);
    }
  }
);

/** One store's rollout mode + who last changed it (from the `assistant.mode` audit rows), so the super-admin control can show the trail. */
assistantAdminRoutes.get(
  '/stores/:storeId/mode',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const storeId = z.string().uuid().parse(req.params.storeId);
      const store = await StoreService.getById(storeId);
      if (!store) throw new AppError(404, 'STORE_NOT_FOUND', 'Store not found');
      const raw = ((store.settings ?? {}) as Record<string, unknown>).assistantMode;
      // AI-ON-BY-DEFAULT-1: the same reading the runtime uses (controls.ts storeModeOf): never saved or not a mode = act, flagged as the default.
      const mode = storeModeOf(raw);
      const isDefault = !modeBody.shape.mode.safeParse(raw).success;
      const last = (await readAuditByResource(storeId, 'store', storeId, 50)).find(
        r => r.action === 'assistant.mode'
      );
      const by = last?.user
        ? [last.user.firstName, last.user.lastName].filter(Boolean).join(' ')
        : '';
      res.setHeader('Cache-Control', 'private, no-store');
      // QA-112: `mode` is the flag the super admin set; `effective` is what the merchant actually gets (same source as /status).
      const st = await assistantState(storeId, override.controls);
      res.json({
        success: true,
        data: {
          mode,
          isDefault,
          effective: { mode: st.controls.mode, reason: st.reason },
          lastChange: last ? { by: by || null, at: last.createdAt } : null,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

assistantAdminRoutes.put(
  '/stores/:storeId/mode',
  writeLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { mode } = modeBody.parse(req.body);
      const storeId = z.string().uuid().parse(req.params.storeId);
      if (!(await StoreService.getById(storeId)))
        throw new AppError(404, 'STORE_NOT_FOUND', 'Store not found');
      await StoreService.setAssistantMode(storeId, mode);
      await auditLog({
        action: 'assistant.mode',
        userId: getAuthUser(req).userId,
        resourceType: 'store',
        resourceId: storeId,
        storeId,
        ip: req.ip,
        userAgent: req.get('user-agent'),
        details: { mode },
      });
      res.json({ success: true, data: { mode } });
    } catch (err) {
      next(err);
    }
  }
);
