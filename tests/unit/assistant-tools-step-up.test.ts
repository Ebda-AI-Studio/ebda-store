/**
 * TEN-4 for the assistant (sibling of step-up-guarded-routes.test.ts). A tool that does what a step-up-guarded route does, or moves money out, must
 * refuse a stale / missing sign-in (`ctx.authTime`, the token's `auth_time`) at preview AND apply, with the SAME window as `requireRecentLogin`.
 *
 * Default-deny: every change tool that is `money: true` or sits on a `team.` / `integrations.` capability must be either COVERED (declares `stepUp`)
 * or listed in EXEMPT with a reason. A NEW money tool therefore fails this file until someone decides which.
 *
 * Mutation reasoning: dropping `stepUp: true` from a tool -> COVERED / classification tests fail; deleting `assertRecentLogin` from kit.ts preview or
 * apply -> the stale cases below stop rejecting and fail; changing the window in step-up.ts to its own number -> the "same window" test fails.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';
import type { ToolSpec } from '@ebda/shared/smart-layer';

const m = vi.hoisted(() => ({ runAsMerchant: vi.fn() }));
vi.mock('@api/lib/repo-factory', () => ({
  storeDb: vi.fn(),
  storeSmartLayer: vi.fn(),
  storeRepo: vi.fn(),
}));
vi.mock('@api/cf/bindings', () => ({ cfBindings: () => undefined }));
vi.mock('@api/mcp/run-as-merchant', () => ({
  MerchantForbidden: class extends Error {},
  assertMerchantMay: async () => undefined,
  runAsMerchant: m.runAsMerchant,
}));

import { changeTools } from '@api/smart-layer/tools/change-tools';
import { needsStepUp } from '@api/smart-layer/tools/kit';
import { StepUpRequired, stepUpAppError, type SessionTurnCtx } from '@api/smart-layer/step-up';
import { requireRecentLogin, STEP_UP_MAX_AGE_SECONDS } from '@api/middleware/require-mfa';
import { STEP_UP_MAX_AGE_SECONDS as WINDOW, isLoginRecent } from '@api/lib/step-up';

/** Tools that demand a recent sign-in. Adding a tool here without `stepUp: true` (or the reverse) fails. */
const COVERED = [
  'affiliate_payout', // twin POST /affiliates/:id/payouts (step-up in PR #1176); money out
  'order_refund', // money back to the customer through the gateway
  'return_complete_refund', // money back to the customer (gateway / store credit)
  'wallet_adjust', // store credit in or out of a customer wallet
  'staff_remove', // twin DELETE /staff/:userId (requireRecentLogin); changes who has access
  'merchant_mcp_write_switch', // twin PUT /integrations/merchant-mcp/write-switch (requireRecentLogin)
].sort();

/** Money-flagged (or team / integrations) tools deliberately NOT step-up guarded, each with the reason. */
const EXEMPT: Record<string, string> = {
  order_mark_paid: 'records a payment already received; no money leaves',
  instapay_confirm_order: 'records an inbound InstaPay payment; no money leaves',
  expense_add: 'books a draft expense the merchant approves on the Expenses page',
  backorder_cancel: 'cancels a backorder reservation; no payout',
  shipping_book: 'books a shipment (cancellable); carrier fee, not a payout to a chosen party',
  eta_receipt_retry: 'resubmits a tax receipt; no money moves',
  purchase_order_receive: 'stock + cost bookkeeping',
  stock_adjustment_create: 'stock + cost bookkeeping',
  barcode_count_set: 'stock + cost bookkeeping',
  gold_rate_set: 'a price input, no money moves',
  loyalty_award_points: 'points, not cash; HTTP twin has no step-up',
  cod_settings:
    'checkout fee toggle; the tool never takes gateway keys or secrets (secure screen only)',
  instalments_settings: 'a display estimate on product pages, no provider connected',
  notification_settings:
    'per-event SMS / push switches; channel credentials stay on the guarded secure screen',
  profile_update: "the user's own name / phone; never e-mail, password, 2FA or role",
  whatsapp_consent_revoke: 'removes a messaging permission; moves no money and grants no access',
  plan_change:
    "the merchant's own platform billing (money goes IN to Ebda); HTTP twin has no step-up",
  subscription_cancel: "the merchant's own platform billing; HTTP twin has no step-up",
  subscription_resume: "the merchant's own platform billing; HTTP twin has no step-up",
  instapay_plan_choose: "the merchant's own platform billing; HTTP twin has no step-up",
};

const tools = changeTools();
const byName = new Map(tools.map(t => [t.name, t]));
// default deny: money, plus every capability family that touches credentials, access or who gets paid / messaged
const needsClassification = (t: ToolSpec) =>
  !!t.preview && // write tools only: a read tool cannot change anything
  (!!t.money ||
    /^(team|integrations|payment|notify|account)\./.test(t.capabilityId) ||
    /key|credential/i.test(t.name));

const nowSec = () => Math.floor(Date.now() / 1000);
const ctx = (authTime?: number): SessionTurnCtx => ({
  product: 'store',
  storeId: 'S1',
  userId: 'u1',
  role: 'store_admin',
  locale: 'ar',
  now: Date.now(),
  conversationId: 'c1',
  releaseId: 'r',
  ...(authTime === undefined ? {} : { authTime }),
});

describe('assistant tools: step-up classification (default deny)', () => {
  it('the tools that declare stepUp are exactly the COVERED list', () => {
    expect(
      tools
        .filter(needsStepUp)
        .map(t => t.name)
        .sort()
    ).toEqual(COVERED);
  });

  it('every money / team / integrations tool is covered or explicitly exempt, never neither', () => {
    const unclassified = tools
      .filter(needsClassification)
      .filter(t => !needsStepUp(t) && !(t.name in EXEMPT))
      .map(t => t.name);
    expect(unclassified).toEqual([]);
  });

  it('an exemption never names a missing tool, a covered tool, or a tool that no longer needs classifying', () => {
    for (const name of Object.keys(EXEMPT)) {
      const t = byName.get(name);
      expect(t, `${name} is not a tool any more`).toBeDefined();
      expect(needsStepUp(t!), `${name} is covered AND exempt`).toBe(false);
      expect(needsClassification(t!), `${name} needs no exemption`).toBe(true);
    }
  });
});

describe('the assistant uses the route guard window, not its own copy', () => {
  it('one constant behind requireRecentLogin and the tool check', () => {
    expect(STEP_UP_MAX_AGE_SECONDS).toBe(WINDOW);
    const edge = nowSec() - WINDOW;
    for (const t of [edge + 5, edge - 5, 0, undefined]) {
      const next = vi.fn() as unknown as NextFunction;
      requireRecentLogin(
        { accountsAuthTime: t } as Request & { accountsAuthTime?: number },
        {} as Response,
        next
      );
      const routeRefuses =
        (next as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![0] !== undefined;
      expect(isLoginRecent(t)).toBe(!routeRefuses);
    }
  });

  it('the route-level refusal is the same error requireRecentLogin raises', () => {
    const next = vi.fn() as unknown as NextFunction;
    requireRecentLogin({} as Request, {} as Response, next);
    const guard = (next as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    const mine = stepUpAppError();
    expect(mine).toMatchObject({
      statusCode: guard.statusCode,
      code: guard.code,
      message: guard.message,
    });
    expect(mine.details).toEqual(guard.details);
  });
});

describe.each(COVERED)('%s refuses a stale or missing sign-in', name => {
  const t = () => byName.get(name)!;
  beforeEach(() => {
    m.runAsMerchant.mockReset().mockImplementation(async () => {
      throw new Error('REACHED_SERVICE');
    });
  });
  const stale = [
    ['missing auth_time', undefined],
    ['auth_time 0', 0],
    ['older than the window', nowSec() - WINDOW - 60],
  ] as const;

  for (const [label, at] of stale) {
    it(`preview: ${label} -> StepUpRequired, no card`, async () => {
      await expect(t().preview!(ctx(at), {} as never)).rejects.toBeInstanceOf(StepUpRequired);
    });
    it(`apply: ${label} -> StepUpRequired, the service is never called`, async () => {
      await expect(t().apply!(ctx(at), {} as never, {} as never)).rejects.toBeInstanceOf(
        StepUpRequired
      );
      expect(m.runAsMerchant).not.toHaveBeenCalled();
    });
  }

  it('apply: a fresh sign-in passes the check and reaches the service', async () => {
    await expect(t().apply!(ctx(nowSec()), {} as never, {} as never)).rejects.toThrow(
      'REACHED_SERVICE'
    );
    expect(m.runAsMerchant).toHaveBeenCalledTimes(1);
  });

  it('preview: a fresh sign-in is not refused for step-up', async () => {
    const err = await t().preview!(ctx(nowSec()), {} as never).catch(e => e);
    expect(err).not.toBeInstanceOf(StepUpRequired);
  });
});

describe('the refusal tells the merchant to sign in again, in Arabic and English', () => {
  it('message carries both languages and the STEP_UP_REQUIRED code', () => {
    const e = new StepUpRequired();
    expect(e.code).toBe('STEP_UP_REQUIRED');
    expect(e.message).toMatch(/سجّل دخول تاني/);
    expect(e.message).toMatch(/sign in again/i);
  });
});
