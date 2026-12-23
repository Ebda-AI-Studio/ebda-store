// Image backup expiry chooses only older copies: never the live image, never the newest copy. The switch stays off.
import { describe, expect, it, vi } from 'vitest';

const M = await import('../../../scripts/ops/lib/media-expiry.mjs');

const NOW = new Date('2027-06-01T00:00:00Z');
const OLD = '2027-01-01T00:00:00Z'; // 151 days before NOW
const key = (etag: string, name = 'a.jpg') => `media/objects/${etag}/${name}.age`;
const entry = (over: Record<string, unknown> = {}) => ({
  etag: 'e2',
  backupKey: key('e2'),
  copiedAt: OLD,
  ...over,
});
const choose = (objects: Record<string, unknown>, over: Record<string, unknown> = {}) =>
  M.chooseExpiredMedia({ manifest: { version: 1, objects }, now: NOW, ...over }).map(
    (c: { backupKey: string }) => c.backupKey
  );

describe('choosing expired image copies', () => {
  it('takes an older copy of a live image once it is past 93 days', () => {
    expect(choose({ 'a.jpg': entry({ previous: [key('e1')] }) })).toEqual([key('e1')]);
  });

  it('never the only copy of a live image, however old', () => {
    expect(choose({ 'a.jpg': entry({ copiedAt: '2020-01-01T00:00:00Z' }) })).toEqual([]);
  });

  it('never the newest copy of a deleted image', () => {
    const e = entry({ deletedAt: OLD, previous: [key('e1')] });
    expect(choose({ 'a.jpg': e })).toEqual([key('e1')]);
  });

  it('never the newest copy when the image went back to an earlier content', () => {
    const e = entry({ backupKey: key('e1'), previous: [key('e1'), key('e2')] });
    expect(choose({ 'a.jpg': e })).toEqual([key('e2')]);
  });

  it('keeps an older copy that was replaced within 93 days, or at an unreadable date', () => {
    for (const copiedAt of ['2027-03-01T00:00:00Z', 'not a date', undefined])
      expect(choose({ 'a.jpg': entry({ copiedAt, previous: [key('e1')] }) })).toEqual([]);
  });

  it('leaves alone anything outside media/objects/', () => {
    expect(choose({ 'a.jpg': entry({ previous: ['cf/latest.json'] }) })).toEqual([]);
  });

  it('refuses a manifest it does not understand, and a period shorter than the database backups', () => {
    expect(() => M.chooseExpiredMedia({ manifest: { version: 2, objects: {} } })).toThrow();
    expect(() => M.chooseExpiredMedia({ manifest: null })).toThrow();
    expect(() => choose({}, { days: 30 })).toThrow(/at least 93/);
  });
});

describe('the switch', () => {
  it('is off, and while off nothing is removed', async () => {
    expect(M.MEDIA_EXPIRY_ENABLED).toBe(false);
    const remove = vi.fn();
    const out = await M.expireMedia({ chosen: [{ backupKey: key('e1') }], remove });
    expect(out).toEqual({ removed: 0, wouldRemove: 1 });
    expect(remove).not.toHaveBeenCalled();
  });
});
