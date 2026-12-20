/**
 * PERF-LAYOUT-CACHE: the committed layout response (`GET /public/stores/:storeId/layout`) is cached in KV for EVERY store
 * (`layoutCacheKey`), so every writer of one of its inputs must end in `bustStoreCaches`, which clears that key.
 *
 * Inputs of the payload (routes/public-store-layout.routes.ts `loadStore` + `committedBody`):
 *   - the store row's `layoutSettings`, `template`, `look`;
 *   - the PUBLISHED revision of the home page (`storePageRevision`, `status: 'published'`).
 * The store's status is read from the directory BEFORE the cache, so it never comes out of the cached value.
 *
 * The scan below finds, by syntax tree, every write of those inputs in apps/api/src: a `data: { ... }` object naming one of the
 * three columns, and every `storePageRevision` write call. Each site must be in WRITERS with its proof; a new writer fails the
 * first test until it is listed (and purges). The proofs are checked on the syntax tree too, so a comment cannot satisfy them.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { ROOT, parseSource, findFunction, callsTo, findAll } from './helpers/ts-ast';

const API = path.join(ROOT, 'apps/api/src');
const FIELDS = new Set(['layoutSettings', 'template', 'look']);
const REV_WRITE =
  /\.storePageRevision\.(create|createMany|update|updateMany|upsert|delete|deleteMany)$/;

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' ? [] : files(p);
    return e.name.endsWith('.ts') && !e.name.endsWith('.d.ts') ? [p] : [];
  });
}

type Fn = ts.FunctionLikeDeclaration;
/**
 * The NAMED function a node sits in (a callback inside it, such as `updateStoreThrough(id, tx => ...)`, belongs to it), or, at
 * the top of a route file, the outermost anonymous function: the route handler (`<handler>`).
 */
function enclosing(n: ts.Node): { fn: Fn | undefined; name: string } {
  let outermostAnon: Fn | undefined;
  for (let p = n.parent; p; p = p.parent) {
    if ((ts.isFunctionDeclaration(p) || ts.isMethodDeclaration(p)) && p.name)
      return { fn: p, name: p.name.getText() };
    if (ts.isArrowFunction(p) || ts.isFunctionExpression(p)) {
      if (ts.isVariableDeclaration(p.parent)) return { fn: p, name: p.parent.name.getText() };
      outermostAnon = p;
    }
  }
  return outermostAnon
    ? { fn: outermostAnon, name: '<handler>' }
    : { fn: undefined, name: '<top>' };
}

interface Site {
  file: string;
  name: string;
  fn: Fn | undefined;
  node: ts.Node;
}
function writerSites(): Site[] {
  const out: Site[] = [];
  for (const f of files(API)) {
    const src = fs.readFileSync(f, 'utf8');
    if (!/storePageRevision|layoutSettings|template|look/.test(src)) continue;
    const sf = parseSource(f, src);
    const file = path.relative(API, f).split(path.sep).join('/');
    const add = (node: ts.Node) => out.push({ file, node, ...enclosing(node) });
    for (const n of findAll(sf, (x): x is ts.PropertyAssignment => ts.isPropertyAssignment(x))) {
      if (n.name.getText() !== 'data' || !ts.isObjectLiteralExpression(n.initializer)) continue;
      const names = n.initializer.properties.flatMap(p =>
        ts.isSpreadAssignment(p)
          ? findAll(p, (x): x is ts.PropertyAssignment => ts.isPropertyAssignment(x)).map(x =>
              x.name.getText()
            )
          : p.name
            ? [p.name.getText()]
            : []
      );
      if (names.some(k => FIELDS.has(k))) add(n);
    }
    for (const c of findAll(sf, (x): x is ts.CallExpression => ts.isCallExpression(x)))
      if (REV_WRITE.test(c.expression.getText().replace(/\s+/g, ''))) add(c);
  }
  return out;
}

const PURGES = ['bustStoreCaches', 'purgePublishedCaches', 'applyPublishedLayout'];
const callsAny = (root: ts.Node | undefined, names: string[]) =>
  !!root && names.some(n => callsTo(root, n).length > 0);
const pageBuilder = () => parseSource(path.join(API, 'services/page-builder.service.ts'));
/** Every function in `sf` that calls `callee`. */
const callersIn = (sf: ts.SourceFile, callee: string) =>
  callsTo(sf, callee).map(c => enclosing(c).name);

type Proof =
  | { purges: true } // the writing function itself ends in a purge
  | { onlyCalledBy: string[] } // an internal helper: every caller in its file is listed (and is itself a purging writer)
  | { draftOnly: true } // writes draft revisions only (never served)
  | { purgedByRouteCaller: string } // exported; its only caller is a route handler that purges
  | { creation: true } // a NEW store: no layout entry exists yet (filled only once the directory says active)
  | { notAWrite: string };

const WRITERS: Record<string, Proof> = {
  'services/store.service.ts#updateTemplate': { purges: true },
  'services/store.service.ts#applyLook': { purges: true },
  'services/page-builder.service.ts#applyPublishedLayout': { purges: true },
  'services/page-builder.service.ts#publishDraft': { purges: true },
  'services/page-builder.service.ts#promote': {
    onlyCalledBy: ['publishDraft', 'publishNewRevision'],
  },
  'services/page-builder.service.ts#publishNewRevision': {
    onlyCalledBy: ['rollbackToRevision', 'publishLegacyLayout'],
  },
  'services/page-builder.service.ts#publishLegacyLayout': {
    purgedByRouteCaller: 'routes/store-layout.routes.ts',
  },
  'services/page-builder.service.ts#saveDraft': { draftOnly: true },
  'routes/store-layout.routes.ts#<handler>': { purges: true },
  'services/store.service.ts#createStore': { creation: true },
  'services/provisioning.service.ts#provisionStore': { creation: true },
  'routes/store.routes.ts#<handler>': { notAWrite: 'the PUT /look response body' },
  'lib/ci/planner.ts#planOnboardingStep': { notAWrite: 'a CI planner event payload' },
  'lib/ci/planner.ts#emit': { notAWrite: 'a CI planner event payload' },
};

describe('layout cache: every writer of a layout input purges it', () => {
  const sites = writerSites();
  const key = (s: Site) => `${s.file}#${s.name}`;

  it('every write site of layoutSettings / template / look / a page revision is listed with its proof', () => {
    const unknown = [...new Set(sites.map(key))].filter(k => !(k in WRITERS));
    expect(unknown, 'new layout input writer: make it end in bustStoreCaches and list it').toEqual(
      []
    );
    // and the table holds no stale entry (each one still names a real write site)
    const found = new Set(sites.map(key));
    expect(Object.keys(WRITERS).filter(k => !found.has(k))).toEqual([]);
  });

  it('each listed writer is proven to purge (or not to need it)', () => {
    const sf = pageBuilder();
    for (const s of sites) {
      const proof = WRITERS[key(s)];
      const where = `${key(s)}:${s.node.getSourceFile().getLineAndCharacterOfPosition(s.node.getStart()).line + 1}`;
      if ('purges' in proof) expect(callsAny(s.fn, PURGES), where).toBe(true);
      else if ('onlyCalledBy' in proof) {
        const callers = new Set(callersIn(sf, s.name));
        expect([...callers].sort(), where).toEqual([...proof.onlyCalledBy].sort());
        for (const c of proof.onlyCalledBy) {
          const fn = findFunction(sf, c);
          // a caller either purges itself or is itself a listed writer with a proof (checked in its own row)
          expect(
            callsAny(fn, PURGES) || `services/page-builder.service.ts#${c}` in WRITERS,
            `${where} <- ${c}`
          ).toBe(true);
        }
      } else if ('draftOnly' in proof) {
        expect(s.fn!.getText(), where).not.toMatch(/['"]published['"]/);
        expect(s.fn!.getText(), where).toMatch(/status: 'draft'/);
      } else if ('purgedByRouteCaller' in proof) {
        const route = parseSource(path.join(API, proof.purgedByRouteCaller));
        const calls = callsTo(route, s.name);
        expect(calls.length, where).toBeGreaterThan(0);
        for (const c of calls)
          expect(callsAny(enclosing(c).fn, ['bustStoreCaches']), where).toBe(true);
        // no other file calls it
        const others = files(API).filter(
          f =>
            !f.endsWith(proof.purgedByRouteCaller) &&
            !f.endsWith('page-builder.service.ts') &&
            fs.readFileSync(f, 'utf8').includes(`${s.name}(`)
        );
        expect(others, where).toEqual([]);
      } else if ('creation' in proof) {
        expect(s.name, where).toMatch(/^(createStore|provisionStore)$/);
      } else {
        expect(proof.notAWrite.length, where).toBeGreaterThan(0);
      }
    }
  });

  it('the purge chain ends in bustStoreCaches, which clears the layout key', () => {
    const sf = pageBuilder();
    expect(
      callsTo(findFunction(sf, 'applyPublishedLayout')!, 'purgePublishedCaches').length
    ).toBeGreaterThan(0);
    expect(
      callsTo(findFunction(sf, 'purgePublishedCaches')!, 'bustStoreCaches').length
    ).toBeGreaterThan(0);
    expect(
      callsTo(findFunction(sf, 'rollbackToRevision')!, 'applyPublishedLayout').length
    ).toBeGreaterThan(0);
    expect(callsTo(findFunction(sf, 'applyFamilyForLook')!, 'publishDraft').length).toBeGreaterThan(
      0
    );
    const store = parseSource(path.join(API, 'services/store.service.ts'));
    const bust = findFunction(store, 'bustStoreCaches')!;
    const invalidated = callsTo(bust, 'invalidateCached').map(c => c.arguments[0]?.getText());
    expect(invalidated).toContain('layoutCacheKey(storeId)');
    // the generic settings update builds its `data` from the request (no literal the scan sees): it purges too
    expect(callsAny(findFunction(store, 'update'), ['bustStoreCaches'])).toBe(true);
  });

  it('the route caches through getCached (generation guard) for every store, after the directory status check', () => {
    const route = parseSource(path.join(API, 'routes/public-store-layout.routes.ts'));
    const cached = callsTo(route, 'getCached');
    expect(cached).toHaveLength(1);
    expect(cached[0].arguments[0].getText()).toBe('layoutCacheKey(storeId)');
    // never a demo-only condition again
    expect(cached[0].getText()).not.toMatch(/isDemo/);
    const src = route.getText();
    expect(src.indexOf('lookupStoreCached(')).toBeLessThan(src.indexOf('getCached('));
    expect(src).not.toMatch(/redis\.set\(/);
  });
});
