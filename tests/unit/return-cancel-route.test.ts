/**
 * RETURN-CANCEL-1216: `POST /stores/:storeId/returns/admin/:id/cancel` needs a reason, calls
 * ReturnService.cancel with the actor, writes a `return.cancelled` audit row, and surfaces a
 * refused cancel (refund already started) as the service's error.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';

const { mockCancel, mockAudit } = vi.hoisted(() => ({ mockCancel: vi.fn(), mockAudit: vi.fn() }));

vi.mock('@api/middleware/auth', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = { userId: 'u-1', role: 'staff' };
    next();
  },
  customerUserId: () => null,
  rejectImpersonated: (_req: any, _res: any, next: any) => next(),
}));
vi.mock('@api/middleware/store-access', () => ({
  requireStoreAccess: (_req: any, _res: any, next: any) => next(),
  checkStoreAccess: vi.fn().mockResolvedValue(true),
}));
vi.mock('@api/middleware/feature-gate', () => ({
  requireFeature: () => (_req: any, _res: any, next: any) => next(),
}));
vi.mock('@api/middleware/security', async () => ({
  ...(await import('../../apps/api/src/middleware/__tests__/open-limiters')).openLimiters,

  adminReadLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
  auditLog: mockAudit,
  writeLimiter: (_req: any, _res: any, next: any) => next(),
}));
vi.mock('@api/services/return.service', async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, ReturnService: { cancel: mockCancel } };
});

import returnRoutes from '@api/routes/return.routes';
import { AppError } from '@api/middleware/error-handler';

function app() {
  const a = express();
  a.use(express.json());
  a.use('/stores/:storeId/returns', returnRoutes);
  a.use((err: any, _req: any, res: any, _next: any) => {
    res.status(err.statusCode ?? err.status ?? 500).json({ error: { code: err.code } });
  });
  return a;
}
const CANCEL = '/stores/store-1/returns/admin/ret-1/cancel';

describe('return cancel route (RETURN-CANCEL-1216)', () => {
  beforeEach(() => {
    mockCancel.mockReset();
    mockAudit.mockReset();
  });

  it('cancels with the actor and reason, and audits return.cancelled', async () => {
    mockCancel.mockResolvedValue({ id: 'ret-1', returnNumber: 'RET-1', status: 'cancelled' });
    const res = await request(app()).post(CANCEL).send({ reason: 'approved by mistake' });
    expect(res.status).toBe(200);
    expect(mockCancel).toHaveBeenCalledWith('store-1', 'ret-1', 'u-1', 'approved by mistake');
    expect(mockAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'return.cancelled', resourceId: 'ret-1' })
    );
  });

  it('refuses a missing or blank reason before the service is called', async () => {
    expect((await request(app()).post(CANCEL).send({})).status).toBeGreaterThanOrEqual(400);
    expect(
      (await request(app()).post(CANCEL).send({ reason: '   ' })).status
    ).toBeGreaterThanOrEqual(400);
    expect(mockCancel).not.toHaveBeenCalled();
  });

  it('a refused cancel (refund started) is an error and writes no audit row', async () => {
    mockCancel.mockRejectedValue(new AppError(409, 'RETURN_REFUND_STARTED', 'started'));
    const res = await request(app()).post(CANCEL).send({ reason: 'x' });
    expect(res.status).toBe(409);
    expect(mockAudit).not.toHaveBeenCalled();
  });
});
