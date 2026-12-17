import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { throttleKey } from '../../apps/api/src/services/alerts.service';

describe('alert throttle bucket name', () => {
  it('is stable', () => {
    expect(throttleKey('p1', 'Refund needs review', 's1')).toBe(
      throttleKey('p1', 'Refund needs review', 's1')
    );
  });
  it('separates level, title and store (a flapping store A never silences store B)', () => {
    const base = throttleKey('p1', 'Webhook failing', 'storeA');
    expect(throttleKey('p0', 'Webhook failing', 'storeA')).not.toBe(base);
    expect(throttleKey('p1', 'Webhook failing again', 'storeA')).not.toBe(base);
    expect(throttleKey('p1', 'Webhook failing', 'storeB')).not.toBe(base);
    expect(throttleKey('p1', 'Webhook failing')).not.toBe(base);
  });
  it('two different titles never share a key, however crafted (no truncation, no hash)', () => {
    const real = 'Refund needs review';
    expect(throttleKey('p1', `${real} `)).not.toBe(throttleKey('p1', real));
    // fields cannot spill into each other: store "a" + title "5:abc..." vs store "a:5" + shifted title
    expect(throttleKey('p1', '3:abc', 'a')).not.toBe(throttleKey('p1', 'abc', 'a:3'));
    expect(throttleKey('p1', 'b:1:c', 'a')).not.toBe(throttleKey('p1', 'c', 'a:1:b'));
  });
  it('caps the title text at 300 characters but still separates titles that differ inside it or in length', () => {
    const long = 'x'.repeat(5000);
    expect(throttleKey('p1', long).length).toBeLessThan(400);
    expect(throttleKey('p1', 'x'.repeat(299) + 'a')).not.toBe(
      throttleKey('p1', 'x'.repeat(299) + 'b')
    );
    expect(throttleKey('p1', 'x'.repeat(400))).not.toBe(throttleKey('p1', 'x'.repeat(401)));
  });
  it('has no collision across 20000 distinct titles', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 20000; i++) seen.add(throttleKey('info', `title ${i}`, `store-${i % 37}`));
    expect(seen.size).toBe(20000);
  });
  it('uses no crypto hash (CodeQL js/weak-cryptographic-algorithm + js/insufficient-password-hash on this file)', () => {
    const src = readFileSync(
      resolve(__dirname, '../../apps/api/src/services/alerts.service.ts'),
      'utf8'
    );
    expect(src).not.toMatch(/createHash|from 'crypto'|from 'node:crypto'/);
  });
});

describe('throttleKey: one bucket per record id (an order) when one is given', () => {
  const base = throttleKey('p1', 'kashier status poll: amount_mismatch', 'storeA');
  it('two orders in the same store do not share a bucket', () => {
    expect(throttleKey('p1', 'kashier status poll: amount_mismatch', 'storeA', 'order-1')).not.toBe(
      throttleKey('p1', 'kashier status poll: amount_mismatch', 'storeA', 'order-2')
    );
  });
  it('the same order shares its bucket (repeats are still throttled)', () => {
    expect(throttleKey('p1', 'kashier status poll: amount_mismatch', 'storeA', 'order-1')).toBe(
      throttleKey('p1', 'kashier status poll: amount_mismatch', 'storeA', 'order-1')
    );
  });
  it('an alert without one keeps the key it always had', () => {
    expect(throttleKey('p1', 'kashier status poll: amount_mismatch', 'storeA', undefined)).toBe(
      base
    );
    expect(throttleKey('p1', 'kashier status poll: amount_mismatch', 'storeA', 'x')).not.toBe(base);
  });
  it('the id is length-prefixed: no id can spill into another field', () => {
    expect(throttleKey('p1', 't', 'a', 'b:1:c')).not.toBe(throttleKey('p1', 't', 'a', 'b'));
  });
});
