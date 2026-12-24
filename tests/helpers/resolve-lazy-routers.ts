// the key `lazyRouter` (apps/api/src/lib/lazy-modules.ts) tags its handler with; a registry symbol, so no import is needed
const LAZY_ROUTER = Symbol.for('ebda.lazyRouter');

type Layer = { handle?: unknown; route?: unknown };
type Loader = () => Promise<{ stack?: Layer[] }>;

/**
 * LAZY-LOAD-COST-STANDARD-1221: `lazyRouter(() => import('./x.routes.js').then(m => m.xRoutes))` mounts a router that is only loaded on its first
 * request, so a static walk of the Express stack sees an opaque function. This loads every such router and swaps it in for its wrapper, so the
 * route-table scanners (capability coverage, rate-limit coverage, auth/public-mount guards, route manifest) see the same layers a static
 * `router.use(path, xRoutes)` mount would give them. Idempotent. Returns the same router.
 */
export async function resolveLazyRouters<T extends { stack: Layer[] }>(router: T): Promise<T> {
  const walk = async (stack: Layer[]): Promise<void> => {
    for (const layer of stack) {
      const handle = layer.handle as (Record<symbol, unknown> & { stack?: Layer[] }) | undefined;
      const load = handle?.[LAZY_ROUTER] as Loader | undefined;
      if (load) layer.handle = await load();
      const inner = (layer.handle as { stack?: Layer[] } | undefined)?.stack;
      if (Array.isArray(inner)) await walk(inner);
    }
  };
  await walk(router.stack);
  return router;
}

/** `import('@api/routes')` with every lazily mounted router resolved. */
export async function loadApiRoutes(): Promise<{ stack: Layer[] }> {
  const { default: apiRoutes } = await import('@api/routes');
  return resolveLazyRouters(apiRoutes as unknown as { stack: Layer[] });
}
