/**
 * Bosta, part two: the pickup location, the one-pickup-a-day sentence, and tracking read in the DOCUMENTED shape
 * (api.yaml "Business view delivery": history = titles only, timeline = its own names, state = { code, value }).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { BostaCarrier, clearBostaLocationCache } from '@api/services/carriers/bosta.carrier';
import { BostaStub, BOSTA_STUB } from '../stubs/bosta-stub';

const creds = { apiKey: BOSTA_STUB.apiKey, webhookSecret: 'wh-secret' };
const pickupInput = {
  scheduledDate: '2026-10-12',
  numberOfParcels: 2,
  contactPerson: { name: 'Amelia', phone: '+201000000001' },
};

beforeEach(() => clearBostaLocationCache());

// an Error's message is not an own property, so code and message are read apart
const fails = async (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error('expected a refusal');
    },
    (e: { code: string; message: string }) => e
  );

const answering = (routes: Record<string, { status?: number; body: unknown }>) => {
  const seen: Array<{ method: string; path: string; body?: Record<string, unknown> }> = [];
  const fetchImpl = async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const path = u.pathname.replace('/api/v2', '');
    const key = `${init?.method ?? 'GET'} ${path}`;
    seen.push({
      method: init?.method ?? 'GET',
      path,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    const r = routes[key];
    if (!r) return new Response(JSON.stringify({ success: false }), { status: 404 });
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
  };
  return {
    seen,
    carrier: new BostaCarrier({ baseUrl: BOSTA_STUB.baseUrl, fetchImpl: fetchImpl as never }),
  };
};
const list = (items: Array<Record<string, unknown>>) => ({
  success: true,
  data: { total: items.length, list: items },
});

describe('B: pickup without a typed location id', () => {
  it('uses the one location Bosta marks as default', async () => {
    const stub = new BostaStub();
    const carrier = new BostaCarrier({ baseUrl: BOSTA_STUB.baseUrl, fetchImpl: stub.fetch });
    const out = await carrier.requestPickup(creds, pickupInput);
    expect(out.pickupId).toBe('7878001');
    expect(stub.pickups[0]).toMatchObject({ businessLocationId: 'LOC1' }); // LOC1 is the stub's default
    expect(stub.requests.filter(r => r.path === '/pickup-locations')).toHaveLength(1);
  });

  it('a typed location id is used as typed and nothing is listed', async () => {
    const stub = new BostaStub();
    const carrier = new BostaCarrier({ baseUrl: BOSTA_STUB.baseUrl, fetchImpl: stub.fetch });
    await carrier.requestPickup({ ...creds, businessLocationId: 'LOC2' }, pickupInput);
    expect(stub.pickups[0]).toMatchObject({ businessLocationId: 'LOC2' });
    expect(stub.requests.filter(r => r.path === '/pickup-locations')).toHaveLength(0);
  });

  const fillIn = async (p: Promise<unknown>) => {
    const e = await fails(p);
    expect(e.code).toBe('CARRIER_REJECTED');
    expect(e.message).toMatch(/pickup location ID in Settings/);
  };
  it.each([
    ['none marked default', list([{ _id: 'A' }, { _id: 'B' }])],
    ['one location, not marked', list([{ _id: 'A' }])],
    [
      'two marked default',
      list([
        { _id: 'A', isDefault: true },
        { _id: 'B', isDefault: true },
      ]),
    ],
    ['an answer that cannot be read', { success: true, data: { somethingNew: 1 } }],
  ])('%s: never a guess, one plain sentence, no pickup sent', async (_n, body) => {
    const { carrier, seen } = answering({ 'GET /pickup-locations': { body } });
    await fillIn(carrier.requestPickup(creds, pickupInput));
    expect(seen.some(s => s.method === 'POST')).toBe(false);
  });

  it('a key that may not list the locations gets the same sentence', async () => {
    const { carrier } = answering({
      'GET /pickup-locations': { status: 403, body: { success: false, errorCode: 1008 } },
    });
    await fillIn(carrier.requestPickup(creds, pickupInput));
  });

  it('an outage stays an outage (not a settings sentence)', async () => {
    const { carrier } = answering({ 'GET /pickup-locations': { status: 503, body: {} } });
    await expect(carrier.requestPickup(creds, pickupInput)).rejects.toMatchObject({
      code: 'CARRIER_UNAVAILABLE',
    });
  });
});

describe('E: a second pickup on the same day', () => {
  it.each([1078, 2027])('error %s becomes one plain sentence', async code => {
    const { carrier } = answering({
      'POST /pickups': {
        status: 400,
        body: { success: false, message: 'English line', errorCode: code },
      },
    });
    const e = await fails(
      carrier.requestPickup({ ...creds, businessLocationId: 'L1' }, pickupInput)
    );
    expect(e.code).toBe('CARRIER_REJECTED');
    expect(e.message).toContain(code === 1078 ? 'one pickup a day' : 'already created today');
    expect(e.message).not.toContain('English line');
    if (code === 2027) expect(e.message).not.toContain('for that day');
  });

  it('another refusal keeps Bosta message', async () => {
    const { carrier } = answering({
      'POST /pickups': {
        status: 400,
        body: { success: false, message: 'No Fridays', errorCode: 1080 },
      },
    });
    const e = await fails(
      carrier.requestPickup({ ...creds, businessLocationId: 'L1' }, pickupInput)
    );
    expect(e.code).toBe('CARRIER_REJECTED');
    expect(e.message).toContain('No Fridays');
  });
});

const tracked = (data: Record<string, unknown>) =>
  new BostaCarrier({
    baseUrl: BOSTA_STUB.baseUrl,
    fetchImpl: (async () =>
      new Response(JSON.stringify({ success: true, data }), { status: 200 })) as never,
  }).trackShipment(creds, '1');

describe('C: tracking in the documented shape', () => {
  const documented = {
    type: { code: 10, value: 'Send' },
    updatedAt: 'Mon Feb 08 2021 14:38:07 GMT+0200 (Eastern European Standard Time)',
    history: [
      {
        title: 'Created',
        date: '2021-02-08T12:38:07.275Z',
        subs: [{ title: 'You Created this package', date: '2021-02-08T12:38:07.275Z' }],
      },
    ],
  };

  it('the state moves the parcel even when the history only holds the title "Created"', async () => {
    const t = await tracked({
      ...documented,
      state: { code: 30, value: 'In transit between Hubs' },
    });
    expect(t.status).toBe('in_transit');
    expect(t.statusHistory.map(h => h.status)).toEqual(['created', 'in_transit']);
  });

  it('asking again gives the same entries (nothing new is added on a repeat)', async () => {
    const data = { ...documented, state: { code: 30, value: 'x' } };
    const a = await tracked(data);
    const b = await tracked(data);
    expect(b.statusHistory.map(h => [h.status, h.timestamp.getTime()])).toEqual(
      a.statusHistory.map(h => [h.status, h.timestamp.getTime()])
    );
  });

  it('timeline "Picked up" is the pickup from the shop, not out for delivery', async () => {
    const t = await tracked({
      type: { code: 10, value: 'Send' },
      state: { code: 21, value: 'Picked up from business' },
      timeline: [
        { value: 'Created', done: true, date: '2021-02-08T10:00:00Z' },
        { value: 'Picked up', done: true, date: '2021-02-08T12:00:00Z' },
        { value: 'In Transit', done: false },
      ],
    });
    expect(t.statusHistory.map(h => h.status)).toEqual(['created', 'picked_up']);
    expect(t.status).toBe('picked_up');
  });

  it('a timeline entry without done === true counts for nothing (a planned date is not an event)', async () => {
    const t = await tracked({
      type: { code: 10, value: 'Send' },
      state: { code: 9999, value: 'Something new' },
      timeline: [
        { value: 'Created', done: true, date: '2021-02-08T10:00:00Z' },
        { value: 'Delivered', date: '2021-02-10T12:00:00Z' },
        { value: 'Delivered', done: 'yes', date: '2021-02-10T12:00:00Z' },
      ],
    });
    expect(t.statusHistory.map(h => h.status)).toEqual(['created']);
    expect(t.status).toBe('created');
  });

  it('state 41 is out for delivery on a SEND and in transit on a return (the type NAME decides)', async () => {
    const send = await tracked({ ...documented, state: { code: 41, value: 'Picked up' } });
    expect(send.status).toBe('out_for_delivery');
    for (const type of [
      { code: 20, value: 'RTO' },
      { code: 99, value: 'Return to origin' },
      { code: 25, value: 'Customer Return Pickup' },
    ]) {
      const back = await tracked({ ...documented, type, state: { code: 41, value: 'Picked up' } });
      expect(back.status).toBe('in_transit');
    }
  });

  it('returned to the shop (46) reads as returned', async () => {
    const t = await tracked({
      ...documented,
      type: { code: 20, value: 'RTO' },
      state: { code: 46, value: 'Returned to business' },
    });
    expect(t.status).toBe('returned');
    expect(t.statusHistory.at(-1)?.status).toBe('returned');
  });

  it('a state we do not know, and nothing else readable: no entry, nothing changes', async () => {
    const t = await tracked({
      type: { code: 10, value: 'Send' },
      state: { code: 999, value: '?' },
    });
    expect(t.statusHistory).toEqual([]);
  });
});
