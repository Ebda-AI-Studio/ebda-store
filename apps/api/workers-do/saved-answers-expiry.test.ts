import { expect, it } from 'vitest';
import { env, runInDurableObject, runDurableObjectAlarm } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

// The nightly alarm on real workerd: saved answers past 24 hours go, a valid one still answers its repeat without a second run.
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const HOUR = 3_600_000;

it('the alarm removes expired saved answers; a repeat of a valid one does not run again', async () => {
  const store = 'saved-answers';
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(store));
  const rows = <T>(sql: string, ...b: unknown[]) =>
    runInDurableObject(stub, (_i, s) => s.storage.sql.exec(sql, ...b).toArray() as T[]);
  const ledger = () =>
    rows(
      "INSERT INTO erasure_ledger (user_id, store_id, scope, created_at) VALUES ('u1', ?, '{}', ?)",
      store,
      Date.now()
    );
  const finalize = async () => {
    const a = (await stub.moneyOp(
      store,
      'finalizeErasure',
      encodeRpc({ userId: 'u1' }),
      'repeat-key-0001'
    )) as { ok: true; json: string };
    return decodeRpc<{ deleted: number }>(a.json);
  };
  expect(await finalize()).toEqual({ deleted: 0 }); // the first run, saved under the key
  await rows('UPDATE _money_ops SET at = ?', Date.now() - 23 * HOUR);
  const old = Date.now() - 25 * HOUR;
  await rows(
    "INSERT INTO _money_ops (k, op, fp, result, at) VALUES ('expired-01', 'x', 'f', '{}', ?)",
    old
  );
  await rows(
    "INSERT INTO _stock_ops (k, op, fp, result, at) VALUES ('expired-02', 'x', 'f', '{}', ?)",
    old
  );
  await rows(
    "INSERT INTO _idempotency (k, fp, result, at) VALUES ('expired-03', 'f', '{}', ?)",
    old
  );
  await ledger();

  const alarm = async () => {
    await stub.ensureBackupAlarm();
    expect(await runDurableObjectAlarm(stub)).toBe(true);
  };

  // switched off (the default): the nightly run deletes nothing
  await alarm();
  expect(await rows('SELECT k FROM _stock_ops')).toEqual([{ k: 'expired-02' }]);
  expect(await rows('SELECT k FROM _idempotency')).toEqual([{ k: 'expired-03' }]);

  await runInDurableObject(stub, instance => {
    (instance as unknown as { env: Record<string, unknown> }).env.SAVED_ANSWERS_EXPIRY_APPLY =
      'true';
  });
  await alarm();
  expect(await rows('SELECT k FROM _money_ops')).toEqual([{ k: 'repeat-key-0001' }]);
  expect(await rows('SELECT k FROM _stock_ops')).toEqual([]);
  expect(await rows('SELECT k FROM _idempotency')).toEqual([]);
  // a second run would delete the ledger row and answer 1
  expect(await finalize()).toEqual({ deleted: 0 });
  expect(await rows('SELECT user_id FROM erasure_ledger')).toEqual([{ user_id: 'u1' }]);
});
