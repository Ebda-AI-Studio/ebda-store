import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ids = vi.hoisted(() => ({ orderAlertUserIds: vi.fn() }));
vi.mock('../order-alert-audience', () => ids);
vi.mock('@ebda/database', () => ({ prisma: {}, withStore: vi.fn(), withUser: vi.fn() }));
vi.mock('../../lib/definer', () => ({ adminPushPlayerIds: vi.fn() }));
vi.mock('../platform/cutover', () => ({ platformFamilyOnD1: vi.fn() }));
vi.mock('../../config', () => ({
  config: {
    onesignalOrdersAppId: 'app-orders',
    onesignalOrdersRestApiKey: 'test-key',
    ordersUrl: 'https://orders.ebda.app',
  },
}));
vi.mock('../../lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { OneSignalService } from '../onesignal.service';

const order = {
  orderId: 'o1',
  orderNumber: '#1001',
  storeId: 'store-a',
  total: 12500,
  currency: 'EGP',
  customerName: 'Test Buyer',
};
const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: 'n1' }), { status: 200 }));
beforeEach(() => {
  fetchMock.mockClear();
  ids.orderAlertUserIds.mockReset().mockResolvedValue(['owner-1', 'staff-1']);
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const sent = () =>
  JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);

describe('the Orders app new-order alert', () => {
  // The server decides the audience.
  it('is addressed by the server to the people of the shop', async () => {
    await OneSignalService.notifyOrdersAppOfOrder(order);
    expect(ids.orderAlertUserIds).toHaveBeenCalledWith('store-a');
    expect(sent().include_aliases).toEqual({ external_id: ['owner-1', 'staff-1'] });
    expect(sent().target_channel).toBe('push');
    expect(sent()).not.toHaveProperty('filters');
  });

  // Staff of several shops get all their shops' alerts, so each one says which shop it is about.
  it('names the shop in both languages', async () => {
    await OneSignalService.notifyOrdersAppOfOrder({ ...order, storeName: 'Nile Goods' });
    expect(sent().headings).toEqual({
      en: 'New order at Nile Goods',
      ar: 'طلب جديد في Nile Goods',
    });
  });

  it('never shows an id when the shop name is unknown', async () => {
    await OneSignalService.notifyOrdersAppOfOrder(order);
    expect(sent().headings).toEqual({ en: 'New order', ar: 'طلب جديد' });
  });

  it('sends nothing when the shop has nobody to tell', async () => {
    ids.orderAlertUserIds.mockResolvedValue([]);
    await OneSignalService.notifyOrdersAppOfOrder(order);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fails so the step is retried when the people cannot be read', async () => {
    ids.orderAlertUserIds.mockRejectedValue(new Error('db down'));
    await expect(OneSignalService.notifyOrdersAppOfOrder(order)).rejects.toThrow('db down');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
