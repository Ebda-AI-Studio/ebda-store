/** A preview refused for the merchant's ROLE throws `ToolForbidden` (the assistant then says to ask the store owner); no other refusal does. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod/v3';
import { ToolForbidden, type TurnCtx } from '@ebda/shared/smart-layer';

const m = vi.hoisted(() => ({ featureEnabled: vi.fn(), state: vi.fn() }));
vi.mock('@api/lib/logger', () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock('@api/lib/definer', () => ({ insertAuditLog: vi.fn() }));
vi.mock('@api/middleware/security', async () => ({
  ...(await import('../../apps/api/src/middleware/__tests__/open-limiters')).openLimiters,
  auditLog: vi.fn(),
}));
vi.mock('@api/services/feature.service', () => ({
  featureService: { isFeatureEnabled: m.featureEnabled },
}));
vi.mock('@api/lib/store-scoped-read', () => ({
  readInStoreContext: async (_s: string, fn: () => unknown) => fn(),
  runInStoreTenantContext: async (_s: string, fn: () => unknown) => fn(),
}));

import { MerchantForbidden } from '@api/mcp/run-as-merchant';
import { change } from '@api/smart-layer/tools/kit';

const probe = {
  name: 'role_refusal_probe',
  capabilityId: 'probe',
  description: 'probe',
  schema: { args: z.object({}), jsonSchema: { type: 'object', properties: {} } },
  undo: 'none',
  gate: { permission: 'products:delete', feature: 'coupons' },
  state: m.state,
  describe: async () => ({ summary: { ar: 'x', en: 'x' }, rows: [], affectedCount: 0 }),
  run: async () => null,
  audit: { action: 'probe.run', resourceType: 'probe' },
};
const tool = change<Record<string, never>>(probe as never);
const stepUpTool = change<Record<string, never>>({
  ...probe,
  name: 'role_refusal_step_up_probe',
  stepUp: true,
} as never);

const preview = (role: string) =>
  tool.preview!({ storeId: 's1', userId: 'u1', role, locale: 'en' } as TurnCtx, {} as never);
const refusalOf = (role: string) =>
  preview(role).then(
    () => null,
    (e: unknown) => e
  );

describe('what a refused preview throws', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.featureEnabled.mockResolvedValue(true);
    m.state.mockResolvedValue(null);
  });

  it.each(['staff', 'super_admin'])('a role refusal (%s) is ToolForbidden', async role => {
    const err = await refusalOf(role);
    expect(err).toBeInstanceOf(ToolForbidden);
    expect((err as Error).message).toMatch(/FORBIDDEN/);
    expect(m.state).not.toHaveBeenCalled();
  });

  it('a role refusal stays one when the plan lacks the feature too', async () => {
    m.featureEnabled.mockResolvedValue(false);
    expect(await refusalOf('staff')).toBeInstanceOf(ToolForbidden);
  });

  it('a plan refusal is not a role refusal', async () => {
    m.featureEnabled.mockResolvedValue(false);
    const err = await refusalOf('store_admin');
    expect(err).toBeInstanceOf(MerchantForbidden);
    expect(err).not.toBeInstanceOf(ToolForbidden);
  });

  it('a plan lookup that fails is not a role refusal', async () => {
    const down = new Error('down');
    m.featureEnabled.mockRejectedValue(down);
    expect(await refusalOf('store_admin')).toBe(down);
  });

  it('a stale sign-in is not a role refusal', async () => {
    const ctx = { storeId: 's1', userId: 'u1', role: 'store_admin', locale: 'en' } as TurnCtx;
    const err = await stepUpTool.preview!(ctx, {} as never).then(
      () => null,
      (e: unknown) => e
    );
    expect((err as { code?: string }).code).toBe('STEP_UP_REQUIRED');
    expect(err).not.toBeInstanceOf(ToolForbidden);
  });

  it('a missing item is not a role refusal', async () => {
    const missing = new Error('NOT_FOUND');
    m.state.mockRejectedValue(missing);
    expect(await refusalOf('store_admin')).toBe(missing);
  });
});
