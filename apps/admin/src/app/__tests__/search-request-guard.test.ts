/**
 * A screen that sends a typed search term to the API must deal with the answer that arrives after a
 * newer term: cancel the request (AbortSignal) or drop the late answer. Without it a slow old answer
 * paints over the new list.
 *
 * This finds a file that does none of those. It cannot prove the handling is right: each screen's own
 * test does that.
 *
 * NOT COVERED: it reads a file as a whole, so a second request in a file that handles one (a "load
 * more" beside a guarded first page, the invoices fault) passes. Nor does it read apps/orders.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(__dirname, '..', '..');

/**
 * A search term put on a request: `?search=${…}`, `&q=${…}`, `set('q', …)`, `append('search', …)`,
 * or in the header (`searchQueryHeaders(…)`, Ruling SEARCH-P2-9).
 */
const SENDS_TERM =
  /[?&](?:search|q)=\$\{|\.(?:set|append)\(\s*'(?:search|q)'\s*,|\bsearchQueryHeaders\(/;
/** The accepted ways to handle a late answer. Code shapes only: a comment word must not satisfy it. */
const HANDLES_LATE =
  /\.signal\b|\bsignal\.aborted\b|\bsignal: AbortSignal\b|\buseLatestRequest\(|\bif \(!?(?:stale|cancelled)\)|\b(?:gen|ticket|seq) !== \w+\.current\b/;

/** Lines that send the term once, from a button, and paint no search list. The count is exact. */
const ONE_SHOT = [
  // The export download applies the list's current filters.
  {
    file: 'app/stores/[id]/bulk/_hooks/useBulkOperations.ts',
    line: "queryParams.append('search', filters.search)",
    count: 2,
  },
  // "Load order" in pick-and-pack looks one order number up.
  {
    file: 'app/stores/[id]/stock/scan/page.tsx',
    line: 'searchQueryHeaders(wanted)',
    count: 1,
  },
];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/** Links between admin pages carry `?q=` too; only lines that are not a page address count. */
const termLines = (path: string) =>
  readFileSync(path, 'utf8')
    .split('\n')
    .filter(line => SENDS_TERM.test(line) && !/[`'"]\/stores\//.test(line));

const searchLines = (path: string) => {
  const oneShot = ONE_SHOT.filter(o => join(SRC, o.file) === path);
  return termLines(path).filter(line => !oneShot.some(o => line.includes(o.line)));
};

describe('admin search requests', () => {
  const senders = sources(SRC).filter(path => searchLines(path).length > 0);

  it('finds the search screens (the scan itself works)', () => {
    expect(senders.length).toBeGreaterThanOrEqual(12);
  });

  it('every one-shot exemption still matches exactly what it names', () => {
    for (const o of ONE_SHOT) {
      expect(termLines(join(SRC, o.file)).filter(l => l.includes(o.line))).toHaveLength(o.count);
    }
  });

  it('each one cancels or drops the late answer', () => {
    const unguarded = senders
      .filter(path => !HANDLES_LATE.test(readFileSync(path, 'utf8')))
      .map(path => relative(SRC, path));
    expect(unguarded).toEqual([]);
  });
});
