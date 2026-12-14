/**
 * PR 849 review (major 3): the merchant's floating-widget editor and contact form send the WHOLE record back, so one old phone
 * that no longer meets the shared rule must not block saving the rest. A CHANGED bad phone is still a 400 on that field, and a
 * messy valid one is stored normalised.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import express, { type Express } from 'express';
import request from 'supertest';

const h = vi.hoisted(() => ({
  getById: vi.fn(),
  updateFloatingWidget: vi.fn(),
  updateContactInfo: vi.fn(),
}));

vi.mock('@api/middleware/auth', async importOriginal => {
  const actual = await importOriginal<typeof import('@api/middleware/auth')>();
  const pass = (_q: any, _s: any, n: any) => n();
  return { ...actual, authenticate: pass, authorize: () => pass, rejectImpersonated: pass };
});
vi.mock('@api/middleware/require-mfa', () => ({
  requireMfaEnrolled: (_q: any, _s: any, n: any) => n(),
}));
vi.mock('@api/middleware/store-access', () => ({
  requireStoreAccess: (_q: any, _s: any, n: any) => n(),
}));
vi.mock('@api/middleware/feature-gate', () => ({
  requireFeature: () => (_q: any, _s: any, n: any) => n(),
}));
vi.mock('@api/middleware/tenant-context', async importOriginal => {
  const actual = await importOriginal<typeof import('@api/middleware/tenant-context')>();
  const pass = (_q: any, _s: any, n: any) => n();
  return { ...actual, tenantContext: pass, storeScopeContext: pass };
});
vi.mock('@api/services/store.service', async importOriginal => {
  const actual = await importOriginal<typeof import('@api/services/store.service')>();
  return {
    ...actual,
    StoreService: {
      ...(actual as any).StoreService,
      getById: (...a: unknown[]) => h.getById(...a),
      updateFloatingWidget: (...a: unknown[]) => h.updateFloatingWidget(...a),
      updateContactInfo: (...a: unknown[]) => h.updateContactInfo(...a),
    },
  };
});
vi.mock('@api/lib/store-response', () => ({ toSafeStoreResponse: (s: unknown) => s }));

let app: Express;
beforeAll(async () => {
  const { default: storeRoutes } = await import('@api/routes/store.routes');
  const { errorHandler } = await import('@api/middleware/error-handler');
  app = express();
  app.use(express.json());
  app.use('/api/v1/stores', storeRoutes);
  app.use(errorHandler);
});

const LEGACY = 'call after 5pm';
beforeEach(() => {
  vi.clearAllMocks();
  h.updateFloatingWidget.mockResolvedValue({ id: 's1' });
  h.updateContactInfo.mockResolvedValue({ id: 's1' });
  h.getById.mockResolvedValue({
    id: 's1',
    phone: LEGACY,
    phoneAr: null,
    settings: {
      floatingWidget: {
        buttons: [{ id: 'b1', kind: 'whatsapp', whatsappPhone: LEGACY, phoneNumber: '' }],
      },
    },
  });
});

const widget = (b: Record<string, unknown>) => ({
  enabled: true,
  buttons: [{ id: 'b1', kind: 'whatsapp', ...b }],
});

describe('PUT /stores/:id/floating-widget with a legacy stored number', () => {
  it('saving the widget with the old number unchanged is accepted and the number is not rewritten', async () => {
    const res = await request(app)
      .put('/api/v1/stores/s1/floating-widget')
      .send(widget({ whatsappPhone: LEGACY, label: 'Chat' }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const saved = h.updateFloatingWidget.mock.calls[0]![1] as {
      buttons: Array<Record<string, unknown>>;
    };
    expect(saved.buttons[0]!.label).toBe('Chat');
    expect('whatsappPhone' in saved.buttons[0]!).toBe(false);
  });
  it('a CHANGED bad number is a field-level 400 and nothing is saved', async () => {
    const res = await request(app)
      .put('/api/v1/stores/s1/floating-widget')
      .send(widget({ whatsappPhone: 'call me' }));
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toMatch(/phone/i);
    expect(h.updateFloatingWidget).not.toHaveBeenCalled();
  });
  it('a messy valid number is saved normalised', async () => {
    await request(app)
      .put('/api/v1/stores/s1/floating-widget')
      .send(widget({ whatsappPhone: '+20 (100) 123-4567' }))
      .expect(200);
    const saved = h.updateFloatingWidget.mock.calls[0]![1] as {
      buttons: Array<Record<string, unknown>>;
    };
    expect(saved.buttons[0]!.whatsappPhone).toBe('+201001234567');
  });
});

describe('PUT /stores/:id/contact with a legacy stored number', () => {
  it('the old phone sent back unchanged is not a change (and not refused)', async () => {
    const res = await request(app)
      .put('/api/v1/stores/s1/contact')
      .send({ phone: LEGACY, address: 'x' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const saved = h.updateContactInfo.mock.calls[0]![1] as Record<string, unknown>;
    expect('phone' in saved).toBe(false);
    expect(saved.address).toBe('x');
  });
  it('a hotline number is a valid BUSINESS phone (contact is not a shopper field)', async () => {
    await request(app).put('/api/v1/stores/s1/contact').send({ phone: '19123' }).expect(200);
    expect((h.updateContactInfo.mock.calls[0]![1] as Record<string, unknown>).phone).toBe('19123');
  });
  it('a changed bad phone is a 400', async () => {
    await request(app).put('/api/v1/stores/s1/contact').send({ phone: 'call me' }).expect(400);
    expect(h.updateContactInfo).not.toHaveBeenCalled();
  });
});
