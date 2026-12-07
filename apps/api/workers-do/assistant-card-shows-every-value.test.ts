/**
 * One rule for EVERY change tool of the assistant: what a confirm writes can be read on the card, in Arabic and in English.
 * The tools come from the real registry and run over the real services on a real StoreDO + D1 (assistant-world.ts). The arguments are built from each tool's own
 * schema, every field filled (nested fields and list items too), so a new tool or a new field is in the test the moment it exists and fails until its card shows it.
 *   - text, amounts, numbers, dates: the value itself, in full (long text at its maximum length);
 *   - yes/no and choices: changing only that field must change the card;
 *   - ids: the NAME of what the id points at, never only the id.
 */
import { beforeAll, expect, it, vi } from 'vitest';

vi.mock('../src/services/alerts.service', () => ({ sendAlert: vi.fn(async () => ({})) }));
vi.mock('../src/services/feature.service', async orig => {
  const real = await orig<typeof import('../src/services/feature.service')>();
  real.featureService.isFeatureEnabled = (async () => true) as never;
  return real;
});

import { runWithRequestDb } from '@ebda/database';
import type { PreviewDraft, ToolSpec, TurnCtx } from '@ebda/shared/smart-layer';
import { changeTools } from '../src/smart-layer/tools/change-tools';
import { cardValueText } from '../../admin/src/lib/assistant-card-text';
import { seedWorld } from './assistant-world';
import {
  ALLOWED,
  FIXED,
  idTarget,
  outsideRecords,
  scenariosOf,
  valueFor,
} from './assistant-card-cases';

type CardLang = 'ar' | 'en';
const STORE = '11111111-1111-4111-8111-111111111111';
const ctx = (): TurnCtx =>
  ({
    product: 'store',
    storeId: STORE,
    userId: idTarget.owner,
    role: 'store_admin',
    locale: 'ar',
    now: Date.now(),
    conversationId: 'c1',
    authTime: Math.floor(Date.now() / 1000),
    releaseId: 'r1',
  }) as TurnCtx;

type Js = {
  type?: string;
  enum?: string[];
  properties?: Record<string, Js>;
  items?: Js;
  minimum?: number;
  maximum?: number;
  maxLength?: number;
};
type Leaf = { path: string; at: Array<string | number>; js: Js; value: unknown; names?: string[] };

/** Every field filled; `skip` holds the fields this scenario leaves out (either/or fields), and another scenario must then fill them. */
function build(tool: string, js: Js, skip: Set<string>, over: Record<string, unknown>) {
  const leaves: Leaf[] = [];
  let n = 0;
  const go = (s: Js, path: string, at: Array<string | number>, row: number): unknown => {
    if (path in over) {
      const value = over[path];
      const put = (v: unknown, a: Array<string | number>): void => {
        if (v !== null && typeof v === 'object')
          for (const [k, x] of Object.entries(v)) put(x, [...a, Array.isArray(v) ? Number(k) : k]);
        else leaves.push({ path, at: a, js: s, value: v });
      };
      put(value, at);
      return value;
    }
    if (s.type === 'object') {
      const o: Record<string, unknown> = {};
      for (const [k, p] of Object.entries(s.properties ?? {})) {
        const full = path ? `${path}.${k}` : k;
        if (!skip.has(full)) o[k] = go(p, full, [...at, k], row);
      }
      return o;
    }
    if (s.type === 'array') return [1, 2].map((r, i) => go(s.items!, `${path}[]`, [...at, i], r));
    const { value, names } = valueFor(tool, path, s, ++n, row);
    leaves.push({ path, at, js: s, value, names });
    return value;
  };
  return { args: go(js, '', [], 1) as Record<string, unknown>, leaves };
}

// The BEFORE column is what is there now, not what is written: only the name of a target may be read from it.
const [B, E] = ['<<before>>', '<<end>>'];
const textOf = (d: PreviewDraft, lang: CardLang): string => {
  let subject = false;
  return [
    d.summary[lang],
    ...d.rows.map(r => {
      const s = r.after as {
        kind?: string;
        name?: string;
        nameAr?: string;
        variant?: { title: string };
      } | null;
      if (s?.kind === 'product') {
        if (subject) return ''; // the card draws one product row
        subject = true;
        return `${(lang === 'ar' && s.nameAr) || s.name} ${s.variant?.title ?? ''}`;
      }
      return `${r.label[lang]}: ${cardValueText(r.after, lang)}${B}${cardValueText(r.before, lang)}${E}`;
    }),
  ].join('\n');
};
const written = (t: string): string =>
  t
    .split(B)
    .map((part, i) => (i ? part.slice(part.indexOf(E) + E.length) : part))
    .join('');
const hasNumber = (text: string, v: string): boolean =>
  (text.replace(/(\d),(?=\d{3})/g, '$1').match(/\d+(\.\d+)?/g) ?? []).some(
    x => Number(x) === Number(v)
  );
const setAt = (args: unknown, at: Array<string | number>, v: unknown): unknown => {
  const copy = JSON.parse(JSON.stringify(args));
  let o = copy;
  for (const k of at.slice(0, -1)) o = o[k];
  o[at[at.length - 1]!] = v;
  return copy;
};

async function preview(t: ToolSpec, args: unknown): Promise<PreviewDraft> {
  const parsed = t.args.safeParse(args);
  if (!parsed.success)
    throw new Error(
      `args: ${JSON.stringify(parsed.error.issues.map(i => [i.path.join('.'), i.message]))}`
    );
  return runWithRequestDb(
    () => outsideRecords(STORE) as never,
    () => t.preview!(ctx(), parsed.data as never)
  );
}
const allPaths = (s: Js, path = ''): string[] =>
  s.type === 'object'
    ? Object.entries(s.properties ?? {}).flatMap(([k, p]) => allPaths(p, path ? `${path}.${k}` : k))
    : s.type === 'array'
      ? allPaths(s.items!, `${path}[]`)
      : [path];

let unseeded: string[] = [];
beforeAll(async () => {
  unseeded = await seedWorld(STORE, FIXED);
}, 60_000);

it('every value a change tool writes can be read on its card', async () => {
  const problems = new Set<string>();
  const used = new Set<string>();
  let fields = 0;
  const tools = changeTools().filter(t => t.preview);
  for (const t of tools) {
    const js = t.jsonSchema as Js;
    const missing = new Set(allPaths(js));
    fields += missing.size;
    let cards = true;
    for (const sc of scenariosOf(t.name)) {
      const { args, leaves } = build(t.name, js, new Set(sc.skip ?? []), sc.over ?? {});
      const bad = (path: string, why: string): void => {
        const key = `${t.name}.${path}`;
        if (ALLOWED[key]) used.add(key);
        else problems.add(`${key}: ${why}`);
      };
      let d: PreviewDraft;
      try {
        d = await preview(t, args);
      } catch (err) {
        problems.add(
          `${t.name}: NO CARD (${String(err instanceof Error ? err.message : err).slice(0, 260)})`
        );
        cards = false; // already a failure of the whole tool: its fields are not listed one by one
        continue;
      }
      for (const l of leaves) {
        for (const p of [...missing])
          if (p === l.path || p.startsWith(`${l.path}.`) || p.startsWith(`${l.path}[]`))
            missing.delete(p);
        for (const lang of ['ar', 'en'] as const) {
          const full = textOf(d, lang);
          const text = written(full);
          if (l.names) {
            for (const w of l.names)
              if (!full.includes(w)) bad(l.path, `the name is not on the card (${lang})`);
          } else if (typeof l.value === 'boolean' || l.js.enum) {
            const others = l.js.enum ? l.js.enum.filter(x => x !== l.value) : [!l.value];
            if (!others.length) continue; // one possible value: nothing to tell apart
            let seen = false;
            let why = 'changing it does not change the card';
            for (const o of others.slice(0, 4)) {
              try {
                const other = written(textOf(await preview(t, setAt(args, l.at, o)), lang));
                if (other !== text) seen = true;
              } catch (err) {
                why = `no card with another value (${String(err).slice(0, 120)})`;
              }
            }
            if (!seen) bad(l.path, `${why} (${lang})`);
          } else if (typeof l.value === 'number' || /^\d+(\.\d+)?$/.test(String(l.value))) {
            if (!hasNumber(text, String(l.value)))
              bad(l.path, `the number is not on the card (${lang})`);
          } else if (/^\d{4}-\d\d-\d\d/.test(String(l.value))) {
            if (!text.includes(String(l.value).slice(0, 10)))
              bad(l.path, `the date is not on the card (${lang})`);
          } else if (
            l.value !== null &&
            !text.toLowerCase().includes(String(l.value).toLowerCase())
          )
            bad(l.path, `the text is not on the card in full (${lang})`);
        }
      }
    }
    for (const p of cards ? missing : [])
      if (!ALLOWED[`${t.name}.${p}`]) problems.add(`${t.name}.${p}: no scenario fills it`);
  }
  for (const k of Object.keys(ALLOWED))
    if (!used.has(k)) problems.add(`${k}: allowed, but the card shows it (remove the entry)`);
  expect(
    [...problems],
    `${tools.length} tools, ${fields} fields; tables without a row: ${unseeded.join(' | ').slice(0, 3000)}`
  ).toEqual([]);
}, 300_000);
