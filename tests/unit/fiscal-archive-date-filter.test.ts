/** A deleted store's archive list honours From/To like a live store does (it used to ignore them without a word). */
import { describe, it, expect } from 'vitest';
import { pageArchivedDocuments } from '@api/lib/fiscal-archive-store';

const doc = (id: string, iso: string) =>
  ({ id, docType: 'invoice', number: id, originalNumber: null, issuedAt: new Date(iso) }) as never;
const DOCS = [
  doc('a', '2026-01-10T10:00:00Z'),
  doc('b', '2026-02-10T10:00:00Z'),
  doc('c', '2026-03-10T10:00:00Z'),
];
const ids = (r: { documents: { id: string }[] }) => r.documents.map(d => d.id);

describe('pageArchivedDocuments date range', () => {
  it('from and to cut the list, both ends inclusive', () => {
    expect(
      ids(pageArchivedDocuments(DOCS, { from: new Date('2026-02-01'), to: new Date('2026-02-28') }))
    ).toEqual(['b']);
    expect(ids(pageArchivedDocuments(DOCS, { to: new Date('2026-02-10T10:00:00Z') }))).toEqual([
      'b',
      'a',
    ]);
    expect(ids(pageArchivedDocuments(DOCS, { from: new Date('2026-02-10T10:00:00Z') }))).toEqual([
      'c',
      'b',
    ]);
  });
  it('no dates keeps everything', () => {
    expect(ids(pageArchivedDocuments(DOCS, {}))).toEqual(['c', 'b', 'a']);
  });
});
