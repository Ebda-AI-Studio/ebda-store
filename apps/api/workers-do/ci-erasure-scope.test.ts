import { env } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { ciSurface, gunzipText, gzipText, type R2BucketLike } from '../src/cf/erasure';
import {
  ciBuyerIndexKey,
  ciBuyerTombstoneKey,
  ciDlqKey,
  ciPartitionPrefix,
} from '../src/lib/ci/layout';

it('erases CI rows and parked events only for the requested store of a shared buyer key', async () => {
  const { CI_BUCKET: bucket } = env as unknown as { CI_BUCKET: R2Bucket };
  const a = 'ci-erasure-a';
  const b = 'ci-erasure-b';
  const buyerKey = 'ab'.repeat(32);
  const aRow = { storeId: a, orderId: 'a-indexed', buyerKey };
  const aUnindexedRow = { storeId: a, orderId: 'a-unindexed', buyerKey };
  const aOtherRow = { storeId: a, orderId: 'a-other', buyerKey: 'cd'.repeat(32) };
  const bRow = { storeId: b, orderId: 'b-indexed', buyerKey };
  const aPrefix = ciPartitionPrefix(a, '2026-11-03');
  const aIndexed = `${aPrefix}indexed.ndjson.gz`;
  const aUnindexed = `${aPrefix}unindexed.ndjson.gz`;
  const bIndexed = `${ciPartitionPrefix(b, '2026-11-03')}indexed.ndjson.gz`;
  const index = ciBuyerIndexKey(buyerKey);
  const aDlq = ciDlqKey(aRow.orderId);
  const bDlq = ciDlqKey(bRow.orderId);
  const ndjson = (...rows: (typeof aRow)[]) =>
    rows.map(row => JSON.stringify(row)).join('\n') + '\n';
  const bDlqBody = JSON.stringify({ body: bRow });

  await bucket.put(aIndexed, await gzipText(ndjson(aRow)));
  await bucket.put(aUnindexed, await gzipText(ndjson(aUnindexedRow, aOtherRow)));
  await bucket.put(bIndexed, await gzipText(ndjson(bRow)));
  await bucket.put(index, JSON.stringify({ partitions: [aIndexed, bIndexed] }));
  await bucket.put(aDlq, JSON.stringify({ body: aRow }));
  await bucket.put(bDlq, bDlqBody);

  await expect(
    ciSurface(bucket as unknown as R2BucketLike).eraseSubject({
      kind: 'customer',
      requestId: 'ci-erasure-store-scope',
      buyerKey,
      storeIds: [a],
    })
  ).resolves.toEqual({ surface: 'customer-intelligence', erased: 3, remaining: 0 });

  expect(await bucket.get(aIndexed)).toBeNull();
  const readPartition = async (key: string) =>
    gunzipText(await (await bucket.get(key))!.arrayBuffer());
  expect(await readPartition(aUnindexed)).toBe(ndjson(aOtherRow));
  expect(await readPartition(bIndexed)).toBe(ndjson(bRow));
  expect(await (await bucket.get(index))?.json()).toEqual({ partitions: [bIndexed] });
  expect(await bucket.get(aDlq)).toBeNull();
  expect(await (await bucket.get(bDlq))?.text()).toBe(bDlqBody);
  expect(await (await bucket.get(ciBuyerTombstoneKey(a, buyerKey)))?.text()).toBe('1');
  expect(await bucket.get(ciBuyerTombstoneKey(b, buyerKey))).toBeNull();
});
