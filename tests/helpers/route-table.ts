/**
 * The REAL Express route table, flattened to sorted `METHOD /path` rows (every mount, every nested router of `@api/routes`).
 * Shared by tests/unit/route-table-manifest.test.ts (writes the git-ignored apps/api/workers-test/route-table.json the workerd route
 * sweep walks) and by tests that need the table without the file (apps/web store-manifest). Ruling GEN-OUT-2.
 */
import { loadApiRoutes } from './resolve-lazy-routers';
interface Layer {
  route?: { path: string; methods: Record<string, boolean> };
  handle: { stack?: Layer[] };
  regexp: RegExp & { fast_slash?: boolean };
  keys: Array<{ name: string }>;
}

function mountPrefix(layer: Layer): string {
  if (layer.regexp.fast_slash) return '';
  let src = layer.regexp.source;
  src = src.replace(/^\^/, '').replace(/\\\/\?\(\?=\\\/\|\$\)$/, '');
  let i = 0;
  src = src.replace(/\(\?:\(\[\^\\\/\]\+\?\)\)/g, () => `:${layer.keys[i++]?.name ?? 'param'}`);
  // Express 4.21 spells a param mount `(?:/([^/]+?))` once the slashes are unescaped.
  return src
    .replace(/\\\//g, '/')
    .replace(/\(\?:\/\(\[\^\/\]\+\?\)\)/g, () => `/:${layer.keys[i++]?.name ?? 'param'}`);
}

function collect(stack: Layer[], prefix: string, out: Array<[string, string]>) {
  for (const layer of stack) {
    if (layer.route) {
      const p = typeof layer.route.path === 'string' ? layer.route.path : String(layer.route.path);
      for (const m of Object.keys(layer.route.methods)) out.push([m.toUpperCase(), prefix + p]);
    } else if (Array.isArray(layer.handle?.stack)) {
      collect(layer.handle.stack, prefix + mountPrefix(layer), out);
    }
  }
}

export async function buildRouteTable(): Promise<string[]> {
  const apiRoutes = await loadApiRoutes();
  const found: Array<[string, string]> = [];
  collect((apiRoutes as unknown as { stack: Layer[] }).stack, '', found);
  return [...new Set(found.map(([m, p]) => `${m} ${p}`))].sort();
}

/** Independent count of the leaf routes (method + the path as declared on its own router, no mount prefix), for the coverage check. */
export async function leafRoutes(): Promise<Array<[string, string]>> {
  const apiRoutes = await loadApiRoutes();
  const out: Array<[string, string]> = [];
  const walk = (stack: Layer[]) => {
    for (const l of stack) {
      if (l.route) {
        for (const m of Object.keys(l.route.methods))
          out.push([m.toUpperCase(), String(l.route.path)]);
      } else if (Array.isArray(l.handle?.stack)) walk(l.handle.stack);
    }
  };
  walk((apiRoutes as unknown as { stack: Layer[] }).stack);
  return out;
}
