/**
 * A JSON object with the same key twice parses fine (last wins), so the first text is dead and a
 * translator edits the wrong one. `JSON.parse` hides it, so this scans the RAW text with a small
 * tokenizer. Covers every `messages/*.json` in the repo (register 2026-11-30: GUEST_STORE_CREDIT x2).
 * Mutation: re-add a second key to any object in any messages file, this goes red.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const SKIP = new Set([
  'node_modules',
  '.git',
  '.next',
  'dist',
  '.claude',
  '.open-next',
  'coverage',
]);

function messageFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) messageFiles(full, out);
    else if (name.endsWith('.json') && dir.split(sep).pop() === 'messages') out.push(full);
  }
  return out;
}

/** Every `path: key` that an object defines more than once. */
export function duplicateKeys(text: string): string[] {
  const dups: string[] = [];
  const stack: Array<{ keys: Set<string>; path: string } | null> = [];
  let i = 0;
  let pendingKey: string | null = null;
  const readString = (): string => {
    let j = i + 1;
    let s = '';
    while (text[j] !== '"') {
      if (text[j] === '\\') {
        s += text[j] + text[j + 1];
        j += 2;
      } else s += text[j++];
    }
    i = j + 1;
    return s;
  };
  let lastString: string | null = null;
  while (i < text.length) {
    const c = text[i];
    if (c === '"') {
      lastString = readString();
      let k = i;
      while (/\s/.test(text[k])) k++;
      const top = stack[stack.length - 1];
      if (text[k] === ':' && top) {
        if (top.keys.has(lastString)) dups.push(`${top.path}.${lastString}`);
        top.keys.add(lastString);
        pendingKey = lastString;
      }
      continue;
    }
    if (c === '{') {
      const parent = stack[stack.length - 1];
      stack.push({
        keys: new Set(),
        path: parent && pendingKey ? `${parent.path}.${pendingKey}` : (parent?.path ?? '$'),
      });
      pendingKey = null;
    } else if (c === '[') {
      stack.push(null);
      pendingKey = null;
    } else if (c === '}' || c === ']') {
      stack.pop();
    }
    i++;
  }
  return dups;
}

describe('messages/*.json have no duplicate keys', () => {
  const files = messageFiles(ROOT);
  it('finds the message files (guards against a silently empty scan)', () => {
    expect(files.length).toBeGreaterThanOrEqual(2);
  });
  it('detector flags a duplicate the parser hides', () => {
    expect(duplicateKeys('{"a":{"x":"1","x":"2"},"b":1}')).toEqual(['$.a.x']);
    expect(duplicateKeys('{"a":{"x":"1"},"b":{"x":"2"}}')).toEqual([]);
    expect(duplicateKeys('{"a":["q",{"k":1},{"k":2}]}')).toEqual([]);
  });
  for (const f of files) {
    it(relative(ROOT, f), () => {
      expect(duplicateKeys(readFileSync(f, 'utf8'))).toEqual([]);
    });
  }
});
