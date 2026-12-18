/**
 * Finds the raw `fetch(...)` calls and `sendBeacon` uses in the storefront's source, for the tests
 * that pin how a shop's own domain sends its writes.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

export const WEB_SRC = path.resolve(__dirname, '../../apps/web/src');

export interface RawCall {
  file: string; // relative to apps/web/src
  line: number;
  text: string; // the whole `fetch( ... )` call
  isWrite: boolean;
  omitsCookies: boolean;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (name === 'node_modules') continue;
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.(test|spec)\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

export function sourceFiles(): string[] {
  return walk(WEB_SRC);
}

/** Text of the call whose opening paren is at `open` (balanced; strings are not special-cased). */
function callText(src: string, open: number): string {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')' && --depth === 0) return src.slice(open, i + 1);
  }
  return src.slice(open);
}

/** Every `fetch(`, `window.fetch(`, `globalThis.fetch(` and `authFetch(` call in one source text. */
export function scanSource(file: string, src: string): RawCall[] {
  const calls: RawCall[] = [];
  const re = /(?<![\w.])(?:(?:window\.|globalThis\.)?fetch|authFetch)\(/g;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    const text = callText(src, m.index + m[0].length - 1);
    calls.push({
      file,
      line: src.slice(0, m.index).split('\n').length,
      text,
      isWrite:
        /method\s*:\s*['"`](POST|PUT|PATCH|DELETE)['"`]/i.test(text) ||
        // a method that is not a literal GET/HEAD cannot be shown to be a read
        (/\bmethod\b\s*[:,}]/.test(text) && !/method\s*:\s*['"`](GET|HEAD)['"`]/i.test(text)),
      omitsCookies: /credentials\s*:\s*['"`]omit['"`]/.test(text),
    });
  }
  return calls;
}

export function rawFetchCalls(): RawCall[] {
  return sourceFiles().flatMap(full =>
    scanSource(path.relative(WEB_SRC, full), readFileSync(full, 'utf8'))
  );
}

export function sendBeaconUses(): string[] {
  return sourceFiles()
    .filter(f => /navigator\.sendBeacon\s*\(/.test(readFileSync(f, 'utf8')))
    .map(f => path.relative(WEB_SRC, f));
}
