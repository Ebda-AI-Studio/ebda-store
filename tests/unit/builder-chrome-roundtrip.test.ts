/**
 * Round 10 (store#1498): history RESTORE round-trips every part of the store chrome, absent values included.
 *
 * ONE property-style test over the REAL shared functions (snapshotChrome at publish, applyChromePatch + chromeLogoColumns +
 * isFullChromeSnapshot at restore) and the storefront's resolveBottomBar. No module mocks. Many random pairs of stores S1, S2 where
 * every field is absent / empty / set (bottom-bar switches, ar / en copyright, media + legacy logos, lists over the caps):
 *
 *   publish S1 (records snapshot v1), publish S2, restore v1.
 *
 * Asserts, for every pair:
 *   - every part the snapshot marks restorable deep-equals S1 after the restore ('' stays '', absent stays absent);
 *   - a logo is NEVER cleared: a logo the snapshot does not hold is left exactly as the live store (S2) has it;
 *   - restored.chrome === isFullChromeSnapshot(snapshot, live logos), and a full snapshot restored EVERY part;
 *   - resolveBottomBar (isRtl true and false) after the restore equals its output on S1.
 *
 * The generator is seeded (EBDA_PROP_SEED overrides) and a failure prints the seed, the case number and both stores.
 */
import { describe, expect, it } from 'vitest';
import {
  applyChromePatch,
  chromeLogoColumns,
  draftChromeSchema,
  isEbdaMediaUrl,
  isFullChromeSnapshot,
  snapshotChrome,
  type DraftChrome,
} from '@ebda/shared';
import { resolveBottomBar } from '../../apps/web/src/templates/shared/display-helpers';

type Rng = () => number;
/** mulberry32: small, seeded, reproducible. */
function rngFor(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Store = { settings: Record<string, unknown>; logo: string; logoAr: string };

const SEED = Number(process.env.EBDA_PROP_SEED ?? 1498);
const CASES = 400;

const pick = <T>(r: Rng, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
const links = (r: Rng, n: number, key: 'label' | 'name', withEnabled: boolean) =>
  Array.from({ length: n }, (_, i) => ({
    [key]: `${key}${i}-${Math.floor(r() * 1000)}`,
    ...(r() < 0.5 ? { [`${key}Ar`]: `ar${i}` } : {}),
    href: `/p/${i}`,
    ...(withEnabled ? { enabled: r() < 0.7 } : {}),
  }));

/** A list that is absent / empty / short / exactly at the cap / one over it. */
function genList(r: Rng, key: 'label' | 'name', cap: number, withEnabled: boolean) {
  const kind = pick(r, ['absent', 'empty', 'short', 'cap', 'over'] as const);
  if (kind === 'absent') return undefined;
  if (kind === 'empty') return [];
  const n = kind === 'short' ? 1 + Math.floor(r() * 3) : kind === 'cap' ? cap : cap + 1;
  return links(r, n, key, withEnabled);
}

const text = (r: Rng) => pick(r, [undefined, '', 'Acme (c)', 'x'.repeat(250)] as const);
const flag = (r: Rng) => pick(r, [undefined, true, false] as const);
const defined = (o: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

const MEDIA = (r: Rng) => `https://media.ebda.app/stores/s/logo-${Math.floor(r() * 5)}.png`;
const genLogo = (r: Rng) =>
  pick(r, ['none', 'media', 'legacy'] as const) === 'none'
    ? ''
    : r() < 0.6
      ? MEDIA(r)
      : `https://old-host.example.com/l${Math.floor(r() * 5)}.png`;

function genStore(r: Rng): Store {
  const settings: Record<string, unknown> = {};
  const nav = genList(r, 'label', 12, false);
  if (nav) settings.navMenu = nav;
  const bar = pick(r, ['absent', 'empty', 'some'] as const);
  const footer = defined({
    shop: genList(r, 'name', 14, true),
    support: genList(r, 'name', 14, true),
    company: genList(r, 'name', 14, true),
    newsletterEnabled: flag(r),
    bottomBar:
      bar === 'absent'
        ? undefined
        : bar === 'empty'
          ? {}
          : defined({
              enabled: flag(r),
              privacyEnabled: flag(r),
              termsEnabled: flag(r),
              shippingEnabled: flag(r),
              returnsEnabled: flag(r),
              copyrightOverride: text(r),
              copyrightOverrideAr: text(r),
            }),
  });
  if (Object.keys(footer).length > 0 || r() < 0.2) settings.footerLinks = footer;
  const u = pick(r, ['absent', 'empty', 'some'] as const);
  if (u === 'empty') settings.utilityBar = {};
  if (u === 'some')
    settings.utilityBar = defined({
      enabled: flag(r),
      links: genList(r, 'label', 8, true),
    });
  return { settings, logo: genLogo(r), logoAr: genLogo(r) };
}

const BOOL_KEYS = [
  'enabled',
  'privacyEnabled',
  'termsEnabled',
  'shippingEnabled',
  'returnsEnabled',
] as const;
const TEXT_KEYS = ['copyrightOverride', 'copyrightOverrideAr'] as const;
const COLUMNS = ['shop', 'support', 'company'] as const;
const asObj = (v: unknown): Record<string, any> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : {};

/** Every part of the chrome as the storefront reads it (an empty menu = no menu; text clamped to 200 on read). */
function parts(s: Store): Record<string, unknown> {
  const f = asObj(s.settings.footerLinks);
  const bar = asObj(f.bottomBar);
  const u = asObj(s.settings.utilityBar);
  const out: Record<string, unknown> = {
    navMenu: Array.isArray(s.settings.navMenu) ? s.settings.navMenu : [],
    newsletterEnabled: f.newsletterEnabled,
    'utility.enabled': u.enabled,
    'utility.links': u.links,
    logo: s.logo,
    logoAr: s.logoAr,
  };
  for (const c of COLUMNS) out[c] = f[c];
  for (const k of BOOL_KEYS) out[`bar.${k}`] = bar[k];
  for (const k of TEXT_KEYS)
    out[`bar.${k}`] = typeof bar[k] === 'string' ? bar[k].slice(0, 200) : undefined;
  return out;
}

/** Which parts a snapshot holds (and so a restore can put back). */
function restorable(snap: DraftChrome): Set<string> {
  const f = snap.footerLinks ?? {};
  const bar = f.bottomBar ?? {};
  const held = new Set<string>();
  if (snap.navMenu !== undefined) held.add('navMenu');
  if (f.newsletterEnabled !== undefined) held.add('newsletterEnabled');
  for (const c of COLUMNS) if (f[c] !== undefined) held.add(c);
  for (const k of [...BOOL_KEYS, ...TEXT_KEYS]) if (bar[k] !== undefined) held.add(`bar.${k}`);
  if (snap.utilityBar === null || snap.utilityBar?.enabled !== undefined)
    held.add('utility.enabled');
  if (snap.utilityBar === null || snap.utilityBar?.links !== undefined) held.add('utility.links');
  if (typeof snap.logo === 'string' && snap.logo !== '') held.add('logo');
  if (typeof snap.logoAr === 'string' && snap.logoAr !== '') held.add('logoAr');
  return held;
}

const canRestoreLogo = (url: string) => isEbdaMediaUrl(url);

describe('history restore round-trips the store chrome (property test, seeded)', () => {
  it(`publish S1, publish S2, restore v1: ${CASES} random pairs (seed ${SEED})`, () => {
    const r = rngFor(SEED);
    const seen = { full: 0, partial: 0, rtlDiffers: 0 };
    for (let n = 0; n < CASES; n++) {
      const s1 = genStore(r);
      const s2 = genStore(r);
      const where = () =>
        `seed=${SEED} case=${n}\nS1=${JSON.stringify(s1)}\nS2=${JSON.stringify(s2)}`;
      try {
        // publish S1: the revision stores the snapshot of the store as it is once live (through JSON, like the database)
        const snapshot = draftChromeSchema.parse(
          JSON.parse(JSON.stringify(snapshotChrome(s1.settings, undefined, s1, canRestoreLogo)))
        );
        // publish S2 is simply the live store becoming S2; then restore v1 (what the rollback writes)
        const after: Store = {
          settings: applyChromePatch(s2.settings, snapshot),
          logo: s2.logo,
          logoAr: s2.logoAr,
          ...chromeLogoColumns(snapshot),
        };
        const restoredChrome = isFullChromeSnapshot(snapshot, s2);

        const held = restorable(snapshot);
        const want = parts(s1);
        const got = parts(after);
        for (const part of Object.keys(want)) {
          if (part === 'logo' || part === 'logoAr') {
            // a restore NEVER clears a logo: held -> S1's logo, not held -> the live (S2) logo stays
            expect(got[part], `${part}\n${where()}`).toEqual(
              held.has(part) ? want[part] : parts(s2)[part]
            );
          } else if (held.has(part)) {
            expect(got[part], `${part}\n${where()}`).toEqual(want[part]);
          }
        }
        // a snapshot that says it is full restored EVERY chrome part (logos aside: they follow the rule above)
        if (restoredChrome) {
          for (const part of Object.keys(want).filter(p => p !== 'logo' && p !== 'logoAr'))
            expect(held.has(part), `full but ${part} not held\n${where()}`).toBe(true);
        }
        seen[restoredChrome ? 'full' : 'partial']++;
        // a part left out of the snapshot (over the caps, legacy logo...) can never be reported as fully restored
        const anyOver = Object.keys(want).some(p => !held.has(p) && !p.startsWith('logo'));
        if (anyOver) expect(restoredChrome, where()).toBe(false);

        // the Arabic / English footer copyright and the legal links read exactly as they did on S1
        for (const isRtl of [true, false]) {
          const bar = (s: Store) => asObj(asObj(s.settings.footerLinks).bottomBar);
          expect(
            resolveBottomBar(bar(after), 'Shop', isRtl, [], 2026),
            `resolveBottomBar rtl=${isRtl}\n${where()}`
          ).toEqual(resolveBottomBar(bar(s1), 'Shop', isRtl, [], 2026));
        }
        if (
          resolveBottomBar(asObj(asObj(s2.settings.footerLinks).bottomBar), 'Shop', true, [], 2026)
            .copyright !==
          resolveBottomBar(asObj(asObj(s1.settings.footerLinks).bottomBar), 'Shop', true, [], 2026)
            .copyright
        )
          seen.rtlDiffers++;
      } catch (err) {
        if (err instanceof Error && !err.message.includes('seed=')) err.message += `\n${where()}`;
        throw err;
      }
    }
    // the generator really exercises both outcomes and a restore that had something to fix
    expect(seen.full).toBeGreaterThan(0);
    expect(seen.partial).toBeGreaterThan(0);
    expect(seen.rtlDiffers).toBeGreaterThan(0);
  });
});
