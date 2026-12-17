/**
 * Which admin text namespaces (the top-level keys of messages/{ar,en}.json) each route needs.
 *
 * WHY: the root layout used to hand the WHOLE catalogue (885 KB ar / 679 KB en, ~830 KB of it inline in the HTML of the
 * login page) to the client provider. Now the server sends the active language only, and only the namespaces the
 * current route renders; the rest is fetched when a screen needs it (src/i18n/AdminIntlProvider.tsx).
 *
 * HOW: a static walk of the import graph. For a route, the roots are its page and every ancestor `layout`/`template`/
 * `loading`/`error`/`not-found`; the walk follows relative and `@/` imports (type-only imports skipped) and collects
 * the literal namespace of every `useT('x.y')` / `useTranslations('x.y')` / `getTranslations('x.y')` call. The top-level
 * segment (`x`) is the unit. The core set (the root layout's own closure) is sent on every page.
 * It over-approximates (a barrel file drags in its neighbours) and never under-approximates a literal namespace.
 *
 * Non-literal namespaces cannot be read statically. A template literal contributes its literal head; an identifier
 * contributes every `namespace="x"` / `labelNamespace: 'x'` literal in the app (DYNAMIC_SOURCES). An unreadable
 * call that the walker cannot account for throws, so a new one is a failing test, not a missing text.
 *
 * Regenerate: `npm run gen:i18n-routes -w apps/admin`. tests/unit/admin-i18n-route-namespaces.test.ts fails when a
 * route needs a namespace the committed file does not list (extra entries are harmless and are not a failure).
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

export interface RouteNamespaces {
  /** Namespaces every page gets (the root layout and what it always renders). */
  core: string[];
  /** Route pattern (`/stores/[id]/orders`) -> the namespaces it needs beyond `core`. */
  routes: Record<string, string[]>;
  /** Pages that only redirect (route pattern -> the texts their layouts need); they have no row, their area does. */
  redirectOnly: Record<string, string[]>;
}

const SRC_EXT = ['.ts', '.tsx'];
const SPECIAL = ['layout', 'template', 'loading', 'error', 'not-found'];

/** `useT('a.b')`, `useTranslations("a")`, `getTranslations('a')`, `getTranslations({ namespace: 'a' })`. */
const LITERAL_CALL =
  /\b(?:useT|useTranslations|getTranslations)\(\s*(?:\{\s*(?:locale:[^,}]+,\s*)?namespace:\s*)?(['"])([A-Za-z0-9_.]+)\1/g;
/** `useT(`a.b.${x}`)`: the literal head before the first `${` names the namespace. */
const TEMPLATE_CALL = /\b(?:useT|useTranslations|getTranslations)\(\s*`([A-Za-z0-9_.]+)[.$`]/g;
/** Any call whose argument is neither a string literal nor a template literal. */
const ANY_CALL = /\b(?:useT|useTranslations|getTranslations)\(\s*([^)\s][^)]*)?\)/g;
/** A prop an importer passes to a run-time-namespace component: `namespace="x.y"` or `namespace={'x.y'}`. */
const DYNAMIC_SOURCES = /\bnamespace=\s*\{?\s*(['"])([A-Za-z0-9_.]+)\1/g;

/** Files whose namespace is chosen at run time; their importers name it (see namedByImporter). */
export const DYNAMIC_FILES = new Set([
  'components/OrderStatusBadge.tsx',
  'components/SearchTermsField.tsx',
]);

/** `family: { labelNamespace: 'orders.status' ...` in status-tones.ts -> { family: 'orders' }. */
export function familyNamespaces(statusTones: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of statusTones.matchAll(/^ {2}(\w+): \{\s*\n\s*labelNamespace: '([^']+)'/gm)) {
    out[m[1]!] = m[2]!.split('.')[0]!;
  }
  return out;
}

const IMPORT_SPEC =
  /(?:^|[\s;])(?:import|export)\s+(?!type\b)(?:[^'"`;]*?\s+from\s+)?(['"])([^'"]+)\1|\bimport\(\s*(['"])([^'"]+)\3\s*\)|\brequire\(\s*(['"])([^'"]+)\5\s*\)/gm;

export function stripComments(src: string): string {
  // One pass that knows strings: "image/*" or 'http://x' is text, not a comment start. Strings are kept whole
  // (the namespace literals are read from them).
  let out = '';
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    const next = src[i + 1];
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < src.length && src[j] !== c) j += src[j] === '\\' ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j + 1;
    } else if (c === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end < 0 ? src.length : end + 2;
    } else if (c === '/' && next === '/') {
      const end = src.indexOf('\n', i);
      i = end < 0 ? src.length : end;
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}

/** The JSX tags `<name ...>` in `code` (comments already stripped): each tag's own text, braces and strings respected. */
function jsxTags(code: string, name: string): string[] {
  const out: string[] = [];
  const open = new RegExp(`<${name}(?![\\w.])`, 'g');
  for (const m of code.matchAll(open)) {
    let i = m.index! + m[0].length;
    let depth = 0;
    while (i < code.length) {
      const c = code[i]!;
      if (c === '"' || c === "'" || c === '`') {
        const q = c;
        i++;
        while (i < code.length && code[i] !== q) i += code[i] === '\\' ? 2 : 1;
      } else if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0) break;
      i++;
    }
    out.push(code.slice(m.index!, i + 1));
  }
  return out;
}

/**
 * What an importer of a run-time-namespace file asks it to render, read from the importer's own source: a
 * `namespace="x"` prop, and for the status badge the family of EACH `<OrderStatusBadge>` it renders. A badge with no
 * `family` is the default (orders) family, even when other badges in the same file name theirs; a spread or a family
 * chosen at run time could be any family.
 */
export function namedByImporter(
  source: string,
  target: string,
  familyNs: Record<string, string>
): string[] {
  const code = stripComments(source);
  const out = new Set<string>();
  for (const m of code.matchAll(DYNAMIC_SOURCES)) out.add(m[2]!.split('.')[0]!);
  const all = () => Object.values(familyNs).forEach(n => out.add(n));
  if (target.endsWith('OrderStatusBadge.tsx')) {
    const tags = jsxTags(code, 'OrderStatusBadge');
    if (tags.length === 0) out.add('orders'); // used some way other than JSX: the default family
    for (const tag of tags) {
      if (/\{\s*\.\.\./.test(tag)) all();
      const fixed = tag.match(/\bfamily=(?:(['"])(\w+)\1|\{\s*(['"])(\w+)\3\s*\})/);
      if (fixed) {
        const ns = familyNs[fixed[2] ?? fixed[4]!];
        if (ns) out.add(ns);
      } else if (/\bfamily=\{/.test(tag))
        all(); // a family chosen at run time
      else out.add('orders'); // no family at all: the badge's default family is `order`
    }
  } else {
    // another run-time-namespace file: keep the plain reading of `family="x"` / `family={x}`
    for (const m of code.matchAll(/\bfamily=(?:(['"])(\w+)\1|\{\s*(['"])(\w+)\3\s*\})/g)) {
      const ns = familyNs[m[2] ?? m[4]!];
      if (ns) out.add(ns);
    }
    if (/\bfamily=\{\s*[A-Za-z_]/.test(code)) all();
  }
  return [...out];
}

/** A page whose whole job is `redirect(...)`: it calls it and renders no element. */
export function isRedirectOnlyPage(src: string): boolean {
  const code = stripComments(src);
  return /\bredirect\(/.test(code) && !/<[A-Za-z]/.test(code.replace(/\b[A-Za-z]+<[^>]*>/g, ''));
}

function listFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === 'node_modules' || name === '__tests__') continue;
      listFiles(p, out);
    } else if (SRC_EXT.some(e => name.endsWith(e)) && !/\.(test|spec)\.[tj]sx?$/.test(name)) {
      out.push(p);
    }
  }
  return out;
}

export interface FileFacts {
  namespaces: Set<string>;
  imports: string[];
  /** Calls whose namespace is not a literal and not covered by the template rule. */
  dynamicCalls: string[];
}

export function readFacts(src: string): FileFacts {
  const code = stripComments(src);
  const namespaces = new Set<string>();
  for (const m of code.matchAll(LITERAL_CALL)) namespaces.add(m[2]!.split('.')[0]!);
  for (const m of code.matchAll(TEMPLATE_CALL)) namespaces.add(m[1]!.split('.')[0]!);
  const dynamicCalls: string[] = [];
  for (const m of code.matchAll(ANY_CALL)) {
    const arg = (m[1] ?? '').trim();
    // A no-argument useT() has no namespace to read: it is refused like any other non-literal one (the old rule
    // that skipped it assumed keys "read as literals below", and no such code exists).
    if (/^(['"`])/.test(arg) || /^\{\s*(?:locale:[^,}]+,\s*)?namespace:\s*['"]/.test(arg)) continue;
    dynamicCalls.push(arg);
  }
  const imports: string[] = [];
  for (const m of code.matchAll(IMPORT_SPEC)) {
    const spec = m[2] ?? m[4] ?? m[6];
    if (spec) imports.push(spec);
  }
  return { namespaces, imports, dynamicCalls };
}

export function analyse(adminRoot: string): RouteNamespaces {
  const srcDir = join(adminRoot, 'src');
  const appDir = join(srcDir, 'app');
  const files = listFiles(srcDir);
  const known = new Set(files);
  const factsCache = new Map<string, FileFacts>();
  const facts = (f: string): FileFacts => {
    let v = factsCache.get(f);
    if (!v) {
      v = readFacts(readFileSync(f, 'utf8'));
      factsCache.set(f, v);
    }
    return v;
  };

  // A file that chooses its namespace at run time is only allowed if it is listed here AND its importers say which:
  // an importer names it through `namespace="x"` or `family="x"` (status-tones.ts maps a family to its namespace).
  for (const f of files) {
    const fa = facts(f);
    const rel = relative(srcDir, f).split(sep).join('/');
    if (fa.dynamicCalls.length && !DYNAMIC_FILES.has(rel)) {
      throw new Error(
        `${rel}: useT/useTranslations with a non-literal or missing namespace (${fa.dynamicCalls.map(a => a || 'no argument').join(' | ')}). ` +
          `Use a literal, or add the file to DYNAMIC_FILES in scripts/i18n-route-namespaces.ts and make its callers name the namespace.`
      );
    }
  }
  const familyNs = familyNamespaces(readFileSync(join(srcDir, 'lib/status-tones.ts'), 'utf8'));
  const namedBy = (importer: string, target: string): string[] =>
    namedByImporter(readFileSync(importer, 'utf8'), target, familyNs);

  const resolveSpec = (from: string, spec: string): string | null => {
    let base: string;
    if (spec.startsWith('@/')) base = join(srcDir, spec.slice(2));
    else if (spec.startsWith('.')) base = resolve(from, '..', spec);
    else return null; // a package: the admin's text never lives in one
    const candidates = [
      base,
      ...SRC_EXT.map(e => base + e),
      ...SRC_EXT.map(e => join(base, 'index' + e)),
    ];
    return candidates.find(c => known.has(c)) ?? null;
  };

  const closure = (roots: string[]): Set<string> => {
    const seen = new Set<string>();
    const out = new Set<string>();
    const stack = [...roots];
    while (stack.length) {
      const f = stack.pop()!;
      if (seen.has(f)) continue;
      seen.add(f);
      const fa = facts(f);
      fa.namespaces.forEach(n => out.add(n));
      for (const spec of fa.imports) {
        const target = resolveSpec(f, spec);
        if (!target) continue;
        if (facts(target).dynamicCalls.length) namedBy(f, target).forEach(n => out.add(n));
        stack.push(target);
      }
    }
    return out;
  };

  // Core: the root layout (and, through it, the providers every page mounts).
  const rootLayout = join(appDir, 'layout.tsx');
  const core = closure([rootLayout]);

  // Route table: every directory under app/ that holds a page.tsx.
  const routes: Record<string, string[]> = {};
  const pageDirs: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (!statSync(p).isDirectory()) continue;
      if (name === 'api' && dir === appDir) continue;
      walk(p);
    }
    if (existsSync(join(dir, 'page.tsx'))) pageDirs.push(dir);
  };
  walk(appDir);

  /** Redirect-only pages: the texts of the layouts around them, by page route (for the test), and per area (the rows). */
  const redirectOnly: Record<string, string[]> = {};
  const areaRows: Record<string, Set<string>> = {};
  for (const dir of pageDirs) {
    const rel = relative(appDir, dir)
      .split(sep)
      .filter(s => s && !/^\(.*\)$/.test(s));
    // A page that only redirects renders no element, but it answers 200 and the redirect finishes in the browser, so the
    // layouts around it mount first (banners, plan gates): they need their texts, or a raw key shows before the redirect.
    // It gets no row of its own (the row would name the page): its AREA, the directory it sits in, gets a prefix row
    // (`/stores/[id]/*`) that also serves any address under it that no page matches.
    const redirects = isRedirectOnlyPage(readFileSync(join(dir, 'page.tsx'), 'utf8'));
    const roots = redirects ? [] : [join(dir, 'page.tsx')];
    // ancestors, root first: their layouts and special files render around this page
    let cur = appDir;
    const chain = [
      appDir,
      ...relative(appDir, dir)
        .split(sep)
        .filter(Boolean)
        .map(s => (cur = join(cur, s))),
    ];
    for (const d of chain) {
      for (const name of SPECIAL) {
        for (const ext of SRC_EXT) {
          const f = join(d, name + ext);
          if (known.has(f) && f !== rootLayout) roots.push(f);
        }
      }
    }
    const need = [...closure(roots)].filter(n => !core.has(n)).sort();
    if (redirects) {
      redirectOnly['/' + rel.join('/')] = need;
      const area = '/' + [...rel.slice(0, -1), '*'].join('/');
      for (const n of need) (areaRows[area] ??= new Set()).add(n);
    } else routes['/' + rel.join('/')] = need;
  }

  // A URL no page matches (the 404 page, the root error boundary) still renders the root special files.
  const rootSpecial = SPECIAL.flatMap(n => SRC_EXT.map(e => join(appDir, n + e))).filter(
    f => known.has(f) && f !== rootLayout
  );
  routes['/*'] = [...closure(rootSpecial)].filter(n => !core.has(n)).sort();
  // an area's prefix row (`/stores/[id]/*`; the root's is the unmatched row above) adds the texts of its redirect-only pages' layouts
  for (const [area, names] of Object.entries(areaRows)) {
    routes[area] = [...new Set([...(routes[area] ?? []), ...names])].sort();
  }

  return {
    core: [...core].sort(),
    routes: Object.fromEntries(Object.entries(routes).sort(([a], [b]) => a.localeCompare(b))),
    redirectOnly,
  };
}

/** `export const` source for the generated file. */
export function renderGenerated(r: RouteNamespaces): string {
  const rows = Object.entries(r.routes)
    .map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},`)
    .join('\n');
  return `// GENERATED by apps/admin/scripts/gen-i18n-route-namespaces.ts - do not edit by hand.
// Regenerate with: npm run gen:i18n-routes -w apps/admin
// See apps/admin/scripts/i18n-route-namespaces.ts for how the sets are found.
export const CORE_NAMESPACES: readonly string[] = ${JSON.stringify(r.core)};

/** Route pattern -> namespaces needed beyond CORE_NAMESPACES. */
export const ROUTE_NAMESPACES: Readonly<Record<string, readonly string[]>> = {
${rows}
};
`;
}
