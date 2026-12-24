/**
 * A signed-in shopper's cart lookup. One `OR` of session and customer made SQLite walk and sort every cart of the shop on
 * each cart read; the plan of the statement the real code sends (prisma-lite, values bound) is the proof it no longer does.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createPrismaLite } from '../../packages/repo/src/prisma-lite/client';
import { insertSqlite, openSqlite } from '../../packages/repo/test/diff-harness';
import { nodeSqlRunner } from '../../packages/repo/test/node-sql';

const h = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock('@api/lib/repo-factory', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  storeDb: async () => h.db,
}));

const { CartService } = await import('@api/services/cart.service');
const { currentCart } = await import('@api/lib/current-cart');

const META = JSON.parse(
  fs.readFileSync(
    path.resolve(__dirname, '../../packages/cf-schema/generated/prisma-meta.json'),
    'utf8'
  )
);

function open() {
  const sqlite = openSqlite();
  const sent: Array<[string, unknown[]]> = [];
  const base = nodeSqlRunner(sqlite);
  const db = createPrismaLite(
    META,
    {
      ...base,
      all: (sql: string, params: unknown[]) => (sent.push([sql, params]), base.all(sql, params)),
      transactionSync: <T>(fn: () => T) => fn(),
    },
    'store-do',
    { unscoped: true }
  ) as unknown as {
    cart: { findFirst: (a: unknown) => Promise<{ id: string; updatedAt: Date } | null> };
  };
  const plans = () =>
    sent.splice(0).map(([sql, params]) =>
      (
        sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(params as never[])) as Array<{
          detail: string;
        }>
      )
        .map(p => p.detail)
        .join(' | ')
    );
  return { sqlite, db, plans };
}

describe('current cart of a signed-in shopper', () => {
  it('is looked up by session and by customer, never by walking the shop', async () => {
    const { db, plans } = open();
    h.db = db;
    await CartService.view('s', 'sess', 'cust');
    const sent = plans();
    expect(sent).toHaveLength(2);
    expect(sent[0]).toContain('(store_id=? AND session_id=?)');
    expect(sent[1]).toContain('carts_customer_id_idx (customer_id=?)');
  });

  it('is the most recently touched of the two, whichever side it comes from', async () => {
    const { sqlite, db } = open();
    const cart = (id: string, sessionId: string, customerId: string | null, at: number) => ({
      id,
      storeId: 's',
      sessionId,
      customerId,
      createdAt: new Date(at),
      updatedAt: new Date(at),
    });
    insertSqlite(sqlite, 'Cart', [
      cart('a-session', 'sess', null, 2_000),
      cart('b-own', 'old', 'cust', 1_000),
      cart('c-own-newer', 'other', 'cust2', 3_000),
      cart('d-session', 'sess2', null, 500),
    ]);
    const find = (sessionId: string, customerId?: string) =>
      currentCart(
        who =>
          db.cart.findFirst({ where: { storeId: 's', ...who }, orderBy: { updatedAt: 'desc' } }),
        sessionId,
        customerId
      );
    expect((await find('sess', 'cust'))?.id).toBe('a-session');
    expect((await find('sess2', 'cust'))?.id).toBe('b-own');
    expect((await find('sess', 'cust2'))?.id).toBe('c-own-newer');
    expect((await find('none', 'cust'))?.id).toBe('b-own');
    expect(await find('none')).toBeNull();
  });

  it('takes the smaller id when both were touched at the same moment', async () => {
    const at = new Date(1_000);
    const tie = (sessionCartId: string, ownCartId: string) =>
      currentCart(
        async who => ({ id: 'sessionId' in who ? sessionCartId : ownCartId, updatedAt: at }),
        'sess',
        'cust'
      );
    expect((await tie('a', 'b'))?.id).toBe('a');
    expect((await tie('b', 'a'))?.id).toBe('a');
  });
});
