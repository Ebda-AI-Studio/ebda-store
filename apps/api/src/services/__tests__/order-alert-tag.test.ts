import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sendAlert = vi.hoisted(() => vi.fn(async () => 'sent'));
vi.mock('../../config', () => ({
  config: { onesignalOrdersAppId: 'app-orders', onesignalOrdersRestApiKey: 'test-key' },
}));
vi.mock('../../lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../alerts.service', () => ({ sendAlert }));

import { dropOrderAlertTag } from '../order-alert-tag';

const URL_ = 'https://api.onesignal.com/apps/app-orders/users/by/external_id/user-1';
const answer = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status });
const tagged = (storeId: string) => answer(200, { properties: { tags: { store_id: storeId } } });

const fetchMock = vi.fn();
beforeEach(() => {
  fetchMock.mockReset();
  sendAlert.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const patches = () => fetchMock.mock.calls.filter(c => c[1]?.method === 'PATCH');

describe('dropOrderAlertTag (a removed staff member, whose phone may be off)', () => {
  it('clears the tag on the server when it points at the shop they were removed from', async () => {
    fetchMock.mockResolvedValueOnce(tagged('store-a')).mockResolvedValueOnce(answer(202));
    await dropOrderAlertTag('store-a', 'user-1');
    expect(patches()).toHaveLength(1);
    expect(patches()[0][0]).toBe(URL_);
    expect(JSON.parse(patches()[0][1].body)).toEqual({ properties: { tags: { store_id: '' } } });
  });

  it("leaves another shop's alerts alone", async () => {
    fetchMock.mockResolvedValueOnce(tagged('store-b'));
    await dropOrderAlertTag('store-a', 'user-1');
    expect(patches()).toHaveLength(0);
  });

  it('does nothing for a person who never turned alerts on', async () => {
    fetchMock.mockResolvedValueOnce(answer(404));
    await dropOrderAlertTag('store-a', 'user-1');
    expect(patches()).toHaveLength(0);
    expect(sendAlert).not.toHaveBeenCalled();
  });

  it('never throws, and raises an alert after three failures', async () => {
    fetchMock.mockRejectedValue(new Error('down'));
    await expect(dropOrderAlertTag('store-a', 'user-1')).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'staff.remove.order_alert_tag_failed' })
    );
  });
});
