/**
 * "Scan now", the button's route and the assistant's tool: one function decides (owner, plan, hour). The real hour counter runs.
 * A scan that could not be started gives the hour back; a refusal never uses it; a super admin neither uses nor clears it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express, { type Express } from 'express';
import request from 'supertest';
import type { TurnCtx } from '@ebda/shared/smart-layer';

const BASIC = { code: 'basic', nameEn: 'Basic', nameAr: 'الأساسية' };
const h = vi.hoisted(() => ({ send: vi.fn(), role: 'store_admin', gate: vi.fn() }));

vi.mock('@api/lib/inngest/client', () => ({ inngest: { send: h.send } }));
vi.mock('@api/services/inventory/stock-scan-gate', () => ({ stockScanGate: h.gate }));

import { stockScanNow } from '@api/middleware/stock-scan-now';
import { opsInventoryTools } from '@api/smart-layer/tools/ops-inventory.tools';

const KINDS = ['reorder', 'low-stock', 'deadstock'] as const;
const tool = opsInventoryTools().find(t => t.name === 'stock_scan_start')!;

function appFor(kind: (typeof KINDS)[number]): Express {
  const app = express();
  app.use((req, _res, next) => {
    req.user = { userId: 'u1', role: h.role } as never;
    next();
  });
  app.post('/:storeId', stockScanNow(kind));
  app.use(((_err, _req, res, _next) => res.status(500).end()) as express.ErrorRequestHandler);
  return app;
}

beforeEach(() => {
  h.send.mockReset().mockResolvedValue({ ids: ['e1'] });
  h.gate.mockReset().mockResolvedValue({ allowed: true });
});

describe.each(KINDS)('%s', kind => {
  let store: string;
  let press: (role?: string) => Promise<number>;
  const ask = (role = 'store_admin', storeId = store) =>
    tool.read!(
      { storeId, userId: 'u1', role } as TurnCtx,
      tool.args.parse({ check: kind })
    ) as Promise<{ status: string; message: { ar: string; en: string } }>;

  beforeEach(() => {
    const app = appFor(kind);
    store = crypto.randomUUID();
    press = async (role = 'store_admin') => {
      h.role = role;
      return (await request(app).post(`/${store}`)).status;
    };
  });

  it('a scan that could not start gives the hour back, a started one does not', async () => {
    h.send.mockRejectedValueOnce(new Error('queue down'));
    expect(await press()).toBe(500);
    expect(await press()).toBe(202);
    expect(await press()).toBe(429);
  });

  it("a super admin's failed start does not clear the hour the owner used", async () => {
    expect(await press()).toBe(202);
    h.send.mockRejectedValueOnce(new Error('queue down'));
    expect(await press('super_admin')).toBe(500);
    expect(await press()).toBe(429);
  });

  it('assistant: the owner starts it for the store of the conversation, and the button shares the same hour', async () => {
    expect((await ask()).status).toBe('started');
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.send.mock.calls[0]![0]).toEqual({
      name: `stock/${kind}-scan-requested`,
      data: { storeId: store, requestedBy: 'u1' },
    });
    expect(await press()).toBe(429);
    const again = await ask();
    expect(again.status).toBe('already_ran');
    expect(again.message.ar).toContain('آخر ساعة');
    expect(again.message.en).toContain('last hour');
    expect(h.send).toHaveBeenCalledTimes(1);
    // another shop has its own hour
    expect((await ask('store_admin', crypto.randomUUID())).status).toBe('started');
  });

  it('assistant: a plan without the check is told the plan, and keeps its hour', async () => {
    h.gate.mockResolvedValueOnce({ allowed: false, feature: 'inventory.basic', upgradeTo: BASIC });
    const no = await ask();
    expect(no.status).toBe('not_available');
    expect(no.message).toEqual({
      ar: 'الفحص ده متاح في باقة الأساسية.',
      en: 'This check is available on the Basic plan.',
    });
    h.gate.mockResolvedValueOnce({ allowed: false, feature: 'inventory.basic', upgradeTo: null });
    expect((await ask()).message.en).toBe('This check is not on for your store.');
    expect(h.send).not.toHaveBeenCalled();
    expect((await ask()).status).toBe('started');
  });

  it('a staff member is refused in both places, before the plan is read and without using the hour', async () => {
    const no = await ask('staff');
    expect(no.status).toBe('forbidden');
    expect(no.message.ar).toContain('صاحب المتجر');
    expect(await press('staff')).toBe(403);
    expect(h.gate).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
    expect((await ask()).status).toBe('started');
  });

  it("assistant: another shop's id in the arguments is refused", () => {
    const other = crypto.randomUUID();
    expect(tool.args.safeParse({ check: kind, storeId: other }).success).toBe(false);
    expect(tool.args.safeParse({ check: kind, store_id: other }).success).toBe(false);
  });
});
