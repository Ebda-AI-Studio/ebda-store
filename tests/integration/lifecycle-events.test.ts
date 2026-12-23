/**
 * Return timelines and affiliate audit trails over real HTTP. Each store has independent
 * fixtures and identities; setup errors fail the suite instead of skipping assertions.
 */
import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '@ebda/database';
import { API_BASE } from '../helpers/api-base';
import { identityTokenFor } from '../helpers/identity-session';

let left: Awaited<ReturnType<typeof createFixture>>;
let right: Awaited<ReturnType<typeof createFixture>>;
const userIds: string[] = [];
const storeIds: string[] = [];
const returnIds: string[] = [];
const affiliateIds: string[] = [];

async function createUser(suffix: string, role: 'store_admin' | 'staff' | 'customer') {
  const user = await prisma.user.create({
    data: {
      email: `lc-${role}-${suffix}@test.local`,
      passwordHash: 'x',
      firstName: 'LC',
      lastName: 'Fixture',
      role,
      emailVerified: true,
      // AUTH-PASSKEY-1: staff without a second factor are refused (403) even in their own store.
      mfaEnabled: role === 'staff',
    },
  });
  userIds.push(user.id);
  return user.id;
}

async function createAffiliate(storeId: string) {
  const suffix = randomUUID().slice(0, 12);
  const affiliate = await prisma.affiliate.create({
    data: {
      storeId,
      name: 'Test Affiliate LC',
      email: `affiliate-lc-${suffix}@example.test`,
      referralCode: `TESTLC${suffix}`,
      status: 'pending',
    },
  });
  affiliateIds.push(affiliate.id);
  return affiliate;
}

async function createFixture() {
  const suffix = randomUUID();
  const ownerId = await createUser(suffix, 'store_admin');
  const staffId = await createUser(suffix, 'staff');
  const customerId = await createUser(suffix, 'customer');
  const { id: storeId } = await prisma.store.create({
    data: {
      name: `lc-${suffix}`,
      slug: `lc-${suffix}`,
      ownerId,
      plan: 'enterprise',
      status: 'active',
    },
  });
  storeIds.push(storeId);
  await prisma.storeStaff.create({ data: { storeId, userId: staffId } });
  const order = await prisma.order.create({
    data: {
      storeId,
      customerId,
      orderNumber: `LC-${suffix}`,
      status: 'delivered',
      paymentStatus: 'paid',
      subtotal: 10_000,
      total: 10_000,
      shippingAddress: {},
      billingAddress: {},
    },
  });
  const ret = await prisma.return.create({
    data: {
      storeId,
      orderId: order.id,
      customerId,
      returnNumber: `RET-TEST-${suffix}`,
      type: 'return',
      reason: 'Integration test return',
      refundAmount: 0,
      status: 'pending',
    },
  });
  returnIds.push(ret.id);
  await prisma.auditLog.create({
    data: {
      action: 'return.created',
      storeId,
      resourceType: 'return',
      resourceId: ret.id,
      details: { returnNumber: ret.returnNumber, type: 'return' },
    },
  });
  const affiliate = await createAffiliate(storeId);
  await prisma.affiliateEvent.create({
    data: {
      affiliateId: affiliate.id,
      storeId,
      eventType: 'created',
      details: { source: 'integration_test' },
    },
  });
  return {
    storeId,
    ret,
    affiliate,
    staff: await identityTokenFor(staffId),
    owner: await identityTokenFor(ownerId),
  };
}

beforeAll(async () => {
  left = await createFixture();
  right = await createFixture();
});

afterAll(async () => {
  if (returnIds.length) {
    await prisma.returnItem.deleteMany({ where: { returnId: { in: returnIds } } });
    await prisma.return.deleteMany({ where: { id: { in: returnIds } } });
  }
  if (affiliateIds.length) {
    await prisma.affiliateEvent.deleteMany({ where: { affiliateId: { in: affiliateIds } } });
    await prisma.affiliate.deleteMany({ where: { id: { in: affiliateIds } } });
  }
  if (storeIds.length) {
    await prisma.auditLog.deleteMany({ where: { storeId: { in: storeIds } } });
    await prisma.order.deleteMany({ where: { storeId: { in: storeIds } } });
    await prisma.storeStaff.deleteMany({ where: { storeId: { in: storeIds } } });
    await prisma.store.deleteMany({ where: { id: { in: storeIds } } });
  }
  if (userIds.length) await prisma.user.deleteMany({ where: { id: { in: userIds } } });
});

const auth = (token: string) => ({ headers: { Authorization: `Bearer ${token}` } });
const timeline = (store: string, id: string) =>
  `${API_BASE}/stores/${store}/returns/admin/${id}/timeline`;
const trail = (store: string, id: string) =>
  `${API_BASE}/stores/${store}/affiliates/${id}/audit-trail`;

// The owner-only affiliate route and the staff-enabled return route need distinct identities.
describe('Return lifecycle timeline endpoint', () => {
  it('requires admin auth — 401 without token', async () => {
    expect((await fetch(timeline(left.storeId, left.ret.id))).status).toBe(401);
  });

  it('returns 404 for a return that does not exist in the store', async () => {
    expect((await fetch(timeline(left.storeId, randomUUID()), auth(left.staff))).status).toBe(404);
  });

  it.each(['left', 'right'] as const)('returns timeline rows to %s store staff', async side => {
    const { storeId, ret, staff } = side === 'left' ? left : right;
    const res = await fetch(timeline(storeId, ret.id), auth(staff));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(Array.isArray(json.data.timeline)).toBe(true);
    expect(json.data.timeline.length).toBeGreaterThanOrEqual(1);
    const row = json.data.timeline[0];
    expect(row).toHaveProperty('id');
    expect(row).toHaveProperty('at');
    expect(row).toMatchObject({
      action: 'return.created',
      details: { returnNumber: ret.returnNumber },
    });
    expect(json.data.returnNumber).toBe(ret.returnNumber);
  });

  it('refuses staff of a different store even for a return known to exist', async () => {
    const res = await fetch(timeline(right.storeId, right.ret.id), auth(left.staff));
    expect(res.status).toBe(403);
    // FORBIDDEN is the membership refusal; a missing second factor would be another 403 code.
    expect((await res.json()).error.code).toBe('FORBIDDEN');
  });

  it('does not find a real return from the other store in the staff member’s own store', async () => {
    expect((await fetch(timeline(left.storeId, right.ret.id), auth(left.staff))).status).toBe(404);
  });
});

describe('Affiliate audit-trail endpoint', () => {
  it('requires admin auth — 401 without token', async () => {
    expect((await fetch(trail(left.storeId, left.affiliate.id))).status).toBe(401);
  });

  it('returns empty events array for a new affiliate with no events', async () => {
    const affiliate = await createAffiliate(left.storeId);
    const res = await fetch(trail(left.storeId, affiliate.id), auth(left.owner));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data.events).toEqual([]);
  });

  it.each(['left', 'right'] as const)(
    'returns recorded events to the %s store owner',
    async side => {
      const { storeId, affiliate, owner } = side === 'left' ? left : right;
      const res = await fetch(trail(storeId, affiliate.id), auth(owner));
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.data.events.length).toBeGreaterThanOrEqual(1);
      const event = json.data.events[0];
      expect(event).toHaveProperty('id');
      expect(event).toHaveProperty('eventType', 'created');
      expect(event).toHaveProperty('occurredAt');
    }
  );

  it('refuses an owner of a different store even for an affiliate known to exist', async () => {
    expect((await fetch(trail(right.storeId, right.affiliate.id), auth(left.owner))).status).toBe(
      403
    );
  });

  it('does not find a real affiliate from the other store in the owner’s own store', async () => {
    expect((await fetch(trail(left.storeId, right.affiliate.id), auth(left.owner))).status).toBe(
      404
    );
  });
});
