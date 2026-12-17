/**
 * WCAG 4.1.2 guard (admin audit P1-4): every switch in apps/admin/src has an accessible name.
 *   - `<Toggle>` / `<ToggleSwitch>` must pass `label=` (or `aria-label` / `aria-labelledby`).
 *   - any other `role="switch"` element needs `aria-label` / `aria-labelledby`, or must sit inside a `<label>` that names it.
 * No baseline: the audit found 45 nameless switches on 8 pages, all fixed; this keeps it at zero.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { openingTag, stripComments } from '@ebda/shared/design';

const SRC = join(__dirname, '../../apps/admin/src');
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap(n => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return n === 'node_modules' ? [] : walk(p);
    return n.endsWith('.tsx') && !/\.(test|spec)\./.test(n) ? [p] : [];
  });
}

/** `file:line` of every unnamed switch in `src`. */
export function unnamedSwitches(file: string, raw: string): string[] {
  const src = stripComments(raw);
  const out: string[] = [];
  const at = (i: number) => `${file}:${src.slice(0, i).split('\n').length}`;
  const open = /<(?:Toggle|ToggleSwitch)(?=[\s>/])/g;
  let m: RegExpExecArray | null;
  while ((m = open.exec(src)))
    if (!/\b(?:label|aria-label|aria-labelledby)=/.test(openingTag(src, m.index)))
      out.push(at(m.index));
  const re = /<[A-Za-z.]+(?=[\s>])/g;
  while ((m = re.exec(src))) {
    const tag = openingTag(src, m.index);
    if (!/\brole=["']switch["']/.test(tag) || /aria-label(?:ledby)?=/.test(tag)) continue;
    const before = src.slice(0, m.index);
    const wrapped = before.lastIndexOf('<label') > before.lastIndexOf('</label>');
    if (!wrapped) out.push(at(m.index));
  }
  return out;
}

describe('admin switches have accessible names', () => {
  it('self-test: catches a nameless switch, accepts named and label-wrapped ones', () => {
    expect(unnamedSwitches('a.tsx', '<Toggle checked={a} onChange={b} />')).toEqual(['a.tsx:1']);
    expect(unnamedSwitches('a.tsx', '<Toggle checked={a} onChange={b} label="x" />')).toEqual([]);
    expect(
      unnamedSwitches('a.tsx', '<Toggle checked={a} onChange={b} aria-labelledby="x" />')
    ).toEqual([]);
    expect(unnamedSwitches('a.tsx', '<button role="switch" aria-checked={a}>')).toEqual([
      'a.tsx:1',
    ]);
    expect(unnamedSwitches('a.tsx', '<button role="switch" aria-label="x">')).toEqual([]);
    expect(
      unnamedSwitches(
        'a.tsx',
        '<label><span>x</span><input type="checkbox" role="switch"/></label>'
      )
    ).toEqual([]);
    expect(unnamedSwitches('a.tsx', '<label>x</label><input role="switch"/>')).toEqual(['a.tsx:1']);
  });
  it('no switch in apps/admin/src is nameless', () => {
    const bad = walk(SRC).flatMap(p => unnamedSwitches(relative(SRC, p), readFileSync(p, 'utf8')));
    expect(bad).toEqual([]);
  });
});

/**
 * WCAG 4.1.2 for buttons that show no words: a `<button>` / `<Button>` whose whole content is one glyph (✕ × ✎ ← →) or one icon
 * (an `<svg>` or a self-closing icon component) must carry `aria-label` / `aria-labelledby` / `title`, or hold an `sr-only` text.
 * No baseline: the rows found are fixed, this keeps it at zero.
 */
export function namelessIconButtons(file: string, raw: string): string[] {
  const src = stripComments(raw);
  const out: string[] = [];
  const open = /<(button|Button)(?=[\s>])/g;
  let m: RegExpExecArray | null;
  while ((m = open.exec(src))) {
    const tag = openingTag(src, m.index);
    if (tag.endsWith('/>') || /aria-label(?:ledby)?=|\btitle=|\{\.\.\.[a-z]/i.test(tag)) continue;
    const end = src.indexOf(`</${m[1]}>`, m.index + tag.length);
    if (end < 0) continue;
    const body = src.slice(m.index + tag.length, end).trim();
    if (/sr-only/.test(body)) continue;
    const glyph = body.length > 0 && body.length <= 3 && !/[A-Za-z0-9؀-ۿ{<]/.test(body);
    const svg = /^<svg[\s\S]*<\/svg>$/.test(body) && (body.match(/<svg/g) ?? []).length === 1;
    const icon = /^<[A-Z][A-Za-z0-9]*\b[^<>]*\/>$/.test(body);
    if (glyph || svg || icon) out.push(`${file}:${src.slice(0, m.index).split('\n').length}`);
  }
  return out;
}

describe('admin icon-only buttons have accessible names', () => {
  it('self-test: catches a glyph or icon button with no name, accepts named ones', () => {
    expect(namelessIconButtons('a.tsx', '<button onClick={a}>✕</button>')).toEqual(['a.tsx:1']);
    expect(
      namelessIconButtons('a.tsx', '<Button size="icon">\n<Trash2 className="h-4" />\n</Button>')
    ).toEqual(['a.tsx:1']);
    expect(
      namelessIconButtons('a.tsx', '<button><svg viewBox="0 0 1 1"><path d="M0"/></svg></button>')
    ).toEqual(['a.tsx:1']);
    expect(namelessIconButtons('a.tsx', '<button aria-label={t("x")}>✕</button>')).toEqual([]);
    expect(namelessIconButtons('a.tsx', '<button title="x">✕</button>')).toEqual([]);
    expect(
      namelessIconButtons('a.tsx', '<button><svg/><span className="sr-only">x</span></button>')
    ).toEqual([]);
    expect(namelessIconButtons('a.tsx', '<button><Plus />{t("add")}</button>')).toEqual([]);
  });
  it('no icon-only button in apps/admin/src is nameless', () => {
    const bad = walk(SRC).flatMap(p =>
      namelessIconButtons(relative(SRC, p), readFileSync(p, 'utf8'))
    );
    expect(bad).toEqual([]);
  });
});
