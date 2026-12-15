/**
 * "Check now" on the answer-engine page: 202 + the existing event, the owner once an hour per store, a super admin
 * unlimited, staff refused. The real hour counter runs.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const h = vi.hoisted(() => ({ send: vi.fn(), role: 'store_admin', aiOn: true }));
vi.mock('@api/lib/inngest/client', () => ({ inngest: { send: h.send } }));
vi.mock('@api/lib/logger', () => ({
  default: { warn: vi.fn(), debug: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock('@api/lib/store-ai-switch', async () => {
  const { AppError } = await import('@api/middleware/error-handler');
  return {
    assertStoreAiEnabled: async () => {
      if (!h.aiOn) throw new AppError(403, 'AI_DISABLED_BY_MERCHANT', 'AI features are turned off');
    },
  };
});

import { answerEngineRunNow } from '@api/middleware/answer-engine-run-now';

const EVENT = { scan: 'answer-engine/scan-requested', gsc: 'gsc/ingest-requested' } as const;

describe.each(['scan', 'gsc'] as const)('%s run-now', kind => {
  const app = express();
  app.use((req, _res, next) => {
    req.user = { userId: 'u1', role: h.role } as never;
    next();
  });
  app.post('/:storeId', answerEngineRunNow(kind));
  app.use(((e, _q, res, _n) =>
    res
      .status((e as { statusCode?: number }).statusCode ?? 500)
      .end()) as express.ErrorRequestHandler);
  let store: string;
  const press = async (role = 'store_admin') => {
    h.role = role;
    return (await request(app).post(`/${store}`)).status;
  };

  beforeEach(() => {
    store = crypto.randomUUID();
    h.aiOn = true;
    h.send.mockReset().mockResolvedValue({ ids: ['e1'] });
  });

  it('202 and sends the existing event for this store', async () => {
    expect(await press()).toBe(202);
    expect(h.send).toHaveBeenCalledWith({ name: EVENT[kind], data: { storeId: store } });
  });

  it('the owner gets 429 on the second call within the hour, another store has its own hour', async () => {
    expect(await press()).toBe(202);
    expect(await press()).toBe(429);
    expect(h.send).toHaveBeenCalledTimes(1);
    store = crypto.randomUUID();
    expect(await press()).toBe(202);
  });

  it('a super admin is not limited', async () => {
    expect(await press('super_admin')).toBe(202);
    expect(await press('super_admin')).toBe(202);
    expect(h.send).toHaveBeenCalledTimes(2);
  });

  it('staff get 403 and nothing is sent or counted', async () => {
    expect(await press('staff')).toBe(403);
    expect(h.send).not.toHaveBeenCalled();
    expect(await press()).toBe(202);
  });

  it('a send that fails gives the hour back', async () => {
    h.send.mockRejectedValueOnce(new Error('queue down'));
    expect(await press()).toBe(500);
    expect(await press()).toBe(202);
  });

  it('the merchant AI switch off: the scan is refused and nothing is sent or counted; the Search Console sync is not AI', async () => {
    h.aiOn = false;
    if (kind === 'scan') {
      expect(await press()).toBe(403);
      expect(await press('super_admin')).toBe(403);
      expect(h.send).not.toHaveBeenCalled();
      h.aiOn = true;
      expect(await press()).toBe(202); // the refused calls did not use the hour
    } else {
      expect(await press()).toBe(202);
    }
  });
});
