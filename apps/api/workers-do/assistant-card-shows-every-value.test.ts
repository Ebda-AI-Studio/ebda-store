/**
 * One rule for EVERY change tool of the assistant: what a confirm writes can be read on the card, in Arabic and in English.
 * The tools come from the real registry and run over the real services on a real StoreDO + D1 (assistant-world.ts). The arguments are built from each tool's own
 * schema, every field filled (nested fields and list items too), so a new tool or a new field is in the test the moment it exists and fails until its card shows it.
 *   - text, amounts, numbers, dates with their time: a row whose COMPLETE value it is, one row per value (words inside another text, or in the summary, do not count);
 *   - yes/no and choices: changing only that field must change the rows;
 *   - ids: the NAME of what the id points at, as a complete part of a row.
 * A tool on the list PROVEN_CHANGES must pass all of it, also with hard values (equal texts, a text that starts with a shown date, two times on one day, products whose
 * names contain each other or are equal). Every other tool is off in production; its problems are printed, not asserted (CARD_REPORT=1).
 */
import { env } from 'cloudflare:test';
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
import { whenText } from '../src/smart-layer/tools/kit';
import { HELD_BACK, PROVEN_CHANGES } from '../src/smart-layer/proven-changes';
import { cardValueText } from '../../admin/src/lib/assistant-card-text';
import { idOf, seedWorld } from './assistant-world';
import {
  ALLOWED,
  FIXED,
  TRICKY,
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
type Leaf = {
  path: string;
  at: Array<string | number>;
  js: Js;
  value: unknown;
  names?: string[][];
};

/** Every field filled; `skip` holds the fields this scenario leaves out (either/or fields), and another scenario must then fill them. */
const DAY = '2027-03-10';
function build(
  tool: string,
  js: Js,
  skip: Set<string>,
  over: Record<string, unknown>,
  rowsOf: Record<string, number> = {},
  hard?: { products: number[] }
) {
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
    const key = path
      .replace(/(\[\])+$/, '')
      .split('.')
      .pop()!;
    const at0 = /^(product|scopeProduct|crossSellProduct|upsellProduct)Ids?$/.test(key);
    const r = hard && at0 ? hard.products[row - 1]! : rowsOf[path] ? rowsOf[path]! + row - 1 : row;
    let { value, names } = valueFor(tool, path, s, ++n, r);
    if (hard && typeof value === 'string' && !names) {
      if (/^\d{4}-\d\d-\d\dT/.test(value))
        value = `${DAY}T${/^(exp|end)/i.test(key) ? '21:59' : '00:00'}:00.000Z`;
      else if (/^zq/.test(value) && !/slug$/i.test(key) && (s.maxLength ?? 60) >= 30)
        value = `${DAY} half price`;
    }
    leaves.push({ path, at, js: s, value, names });
    return value;
  };
  return { args: go(js, '', [], 1) as Record<string, unknown>, leaves };
}

type Cell = { label: string; parts: string[]; text: string; used: boolean };
const PARTS = / · | × |: |«|»|"|\n/;
/** The rows as the card draws them in one language. BEFORE is what is there now: it names a target, it never proves a written value. */
const cellsOf = (d: PreviewDraft, lang: CardLang): Cell[] =>
  d.rows.flatMap(r => {
    const s = r.after as {
      kind?: string;
      name?: string;
      nameAr?: string;
      variant?: { title: string };
    } | null;
    if (s?.kind === 'product') {
      const own = [(lang === 'ar' && s.nameAr) || s.name!, s.variant?.title ?? ''];
      return [{ label: 'product', parts: own, text: own.join(' · '), used: true }];
    }
    const label = r.label[lang];
    const named = [...label.split(PARTS), ...cardValueText(r.before, lang).split(PARTS)];
    // a list is one value per line
    return (Array.isArray(r.after) && r.after.length ? r.after : [r.after]).map(v => {
      const text = cardValueText(v, lang).trim();
      return {
        label,
        text,
        parts: [...named, ...text.split(PARTS)].map(x => x.trim()),
        used: false,
      };
    });
  });
const faceOf = (d: PreviewDraft, lang: CardLang): string =>
  cellsOf(d, lang)
    .map(c => `${c.label}=${c.text}`)
    .join('\n');
const asNumber = (s: string): number | null => {
  const m = /^[+-]?(\d[\d,]*(?:\.\d+)?)\s*(%|EGP|ج\.م|جنيه)?$/.exec(s.trim());
  return m ? Number(m[1]!.replace(/,/g, '')) : null;
};
const take = (cells: Cell[], ok: (c: Cell) => boolean): boolean => {
  const c = cells.find(x => !x.used && ok(x));
  if (c) c.used = true;
  return !!c;
};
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

/** What is wrong with one card: every leaf of the arguments against the complete values of the rows. */
async function cardProblems(
  t: ToolSpec,
  args: unknown,
  leaves: Leaf[],
  d: PreviewDraft,
  choices: boolean
): Promise<Array<[string, string]>> {
  const out: Array<[string, string]> = [];
  for (const r of d.rows)
    if (!/[؀-ۿ]/.test(r.label.ar)) out.push(['(label)', `no Arabic label: ${r.label.ar}`]);
  for (const lang of ['ar', 'en'] as const) {
    const cells = cellsOf(d, lang);
    const face = faceOf(d, lang);
    for (const l of leaves) {
      const v = String(l.value);
      if (l.value === null) continue;
      if (l.names) {
        if (!l.names.length) out.push([l.path, 'nothing in this test names what the id points at']);
        for (const words of l.names)
          if (!cells.some(c => c.parts.some(p => words.includes(p))))
            out.push([l.path, `the name is not on the card (${lang})`]);
      } else if (typeof l.value === 'boolean' || l.js.enum) {
        if (!choices) continue;
        const others = l.js.enum ? l.js.enum.filter(x => x !== l.value) : [!l.value];
        let seen = !others.length; // one possible value: nothing to tell apart
        let why = 'changing it does not change the rows';
        for (const o of others.slice(0, 4))
          try {
            if (faceOf(await preview(t, setAt(args, l.at, o)), lang) !== face) seen = true;
          } catch (err) {
            why = `no card with another value (${String(err).slice(0, 120)})`;
          }
        if (!seen) out.push([l.path, `${why} (${lang})`]);
      } else if (typeof l.value === 'number' || /^\d+(\.\d+)?$/.test(v)) {
        const n = Math.abs(Number(v));
        if (
          !take(cells, c => asNumber(c.text) === n) &&
          !cells.some(c =>
            [...c.label.split(PARTS), ...c.text.split(PARTS)].some(p => asNumber(p) === n)
          )
        )
          out.push([l.path, `the number is not on the card (${lang})`]);
      } else {
        const want = /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v) ? whenText(v)[lang] : v;
        if (!take(cells, c => c.text === want.trim()))
          out.push([l.path, `no row of its own with the complete value (${lang})`]);
      }
    }
  }
  return out;
}

let unseeded: string[] = [];
const problems = new Map<string, Set<string>>();
let fields = 0;
const tools = changeTools().filter(t => t.preview);
const used = new Set<string>();

beforeAll(async () => {
  unseeded = await seedWorld(STORE, FIXED);
  for (const t of tools) {
    const mine = new Set<string>();
    problems.set(t.name, mine);
    const bad = (path: string, why: string): void => {
      const key = `${t.name}.${path}`;
      if (ALLOWED[key]) used.add(key);
      else mine.add(`${path}: ${why}`);
    };
    const js = t.jsonSchema as Js;
    const missing = new Set(allPaths(js));
    fields += missing.size;
    for (const sc of scenariosOf(t.name)) {
      const skip = new Set(sc.skip ?? []);
      const { args, leaves } = build(t.name, js, skip, sc.over ?? {}, sc.rows);
      let d: PreviewDraft;
      try {
        d = await preview(t, args);
      } catch (err) {
        mine.add(`NO CARD (${String(err instanceof Error ? err.message : err).slice(0, 200)})`);
        continue;
      }
      for (const l of leaves)
        for (const p of [...missing])
          if (p === l.path || p.startsWith(`${l.path}.`) || p.startsWith(`${l.path}[]`))
            missing.delete(p);
      for (const [path, why] of await cardProblems(t, args, leaves, d, true)) bad(path, why);
      // Hard values. A refused card writes nothing, so a refusal is fine here; a card must still show everything.
      for (const products of [TRICKY.inside, TRICKY.equal]) {
        const h = build(t.name, js, skip, sc.over ?? {}, sc.rows, { products });
        let hd: PreviewDraft;
        try {
          hd = await preview(t, h.args);
        } catch {
          continue;
        }
        for (const [path, why] of await cardProblems(t, h.args, h.leaves, hd, false))
          bad(path, `hard values: ${why}`);
        const ids = h.leaves.filter(l => products.some(i => l.value === idOf('products', i)));
        if (products === TRICKY.equal && new Set(ids.map(l => l.value)).size > 1)
          for (const lang of ['ar', 'en'] as const)
            for (const l of ids)
              if (!cellsOf(hd, lang).some(c => c.parts.includes(`#${String(l.value).slice(-6)}`)))
                bad(l.path, `two products with one name cannot be told apart (${lang})`);
      }
    }
    for (const p of missing) if (!ALLOWED[`${t.name}.${p}`]) mine.add(`${p}: no scenario fills it`);
  }
}, 300_000);

it('with CARD_REPORT=1 it stops here and lists the state of every tool', () => {
  expect(problems.size).toBe(tools.length);
  if ((env as unknown as { CARD_REPORT?: string }).CARD_REPORT)
    throw new Error(
      [...problems]
        .map(([n, p]) => `${p.size ? 'RED' : 'GREEN'} ${n} :: ${[...p].slice(0, 5).join(' | ')}`)
        .join('\n')
    );
});

it('every value a switched-on change tool writes can be read on its card', () => {
  const red = [...PROVEN_CHANGES].flatMap(n =>
    [...(problems.get(n) ?? ['not a change tool of the registry'])].map(p => `${n}.${p}`)
  );
  expect(
    red,
    `${tools.length} tools, ${fields} fields; tables without a row: ${unseeded.join(' | ').slice(0, 1500)}`
  ).toEqual([]);
});

it('money out, customer erasure and messages to customers are off whatever their card shows', () => {
  expect(
    tools.filter(t => t.messagesCustomers && PROVEN_CHANGES.has(t.name)).map(t => t.name)
  ).toEqual([]);
  expect(Object.keys(HELD_BACK).filter(n => PROVEN_CHANGES.has(n))).toEqual([]);
  expect(Object.keys(HELD_BACK).filter(n => !tools.some(t => t.name === n))).toEqual([]);
});

it('an allowed gap is a real gap (an entry the card does show is removed)', () => {
  expect(Object.keys(ALLOWED).filter(k => !used.has(k))).toEqual([]);
});
