/**
 * Walks an Express 4 router stack IN ORDER and reports every GET route that is authenticated but has no rate limiter.
 * "Authenticated" and "limited" are both inherited: a `router.use(mw)` applies to every route registered after it in that router
 * (and, when it carries a path, only to routes under that path); a mount applies its preceding middleware to the whole sub-router.
 * Auth = `authenticate` / `optionalAuthenticate` by identity, or any handler whose source calls them (inline wrappers).
 * A limiter = an express-rate-limit instance (`resetKey` + `getKey`).
 */
import { authenticate, optionalAuthenticate } from '@api/middleware/auth';

export interface Layer {
  route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: unknown }> };
  handle: { stack?: Layer[] } & Record<string, unknown>;
  regexp: RegExp & { fast_slash?: boolean };
  keys: Array<{ name: string }>;
}

export const isLimiter = (h: unknown): boolean =>
  typeof (h as { resetKey?: unknown })?.resetKey === 'function' &&
  typeof (h as { getKey?: unknown })?.getKey === 'function';

export const isAuth = (h: unknown): boolean =>
  h === authenticate ||
  h === optionalAuthenticate ||
  (typeof h === 'function' &&
    !isLimiter(h) &&
    /\b(optionalAuthenticate|authenticate)\b/.test(String(h)));

export function mountPrefix(layer: Layer): string {
  if (layer.regexp.fast_slash) return '';
  let i = 0;
  return layer.regexp.source
    .replace(/^\^/, '')
    .replace(/\\\/\?\(\?=\\\/\|\$\)$/, '')
    .replace(/\(\?:\(\[\^\\\/\]\+\?\)\)/g, () => `:${layer.keys[i++]?.name ?? 'param'}`)
    .replace(/\\\//g, '/')
    .replace(/\(\?:\/\(\[\^\/\]\+\?\)\)/g, () => `/:${layer.keys[i++]?.name ?? 'param'}`);
}

interface Inherited {
  prefix: string;
  auth: boolean;
  limiter: boolean;
}
const norm = (p: string) => p.replace(/:\w+/g, ':p');
/** Does middleware mounted at `mwPrefix` run for the route `full`? */
export const covers = (mwPrefix: string, full: string) => {
  const a = norm(mwPrefix);
  const b = norm(full);
  return a === '' || b === a || b.startsWith(a.endsWith('/') ? a : `${a}/`);
};

/** `GET /full/path` rows of authenticated GETs with no limiter anywhere above or at them. */
export function unlimitedAuthenticatedGets(root: Layer[]): string[] {
  const out: string[] = [];
  const walk = (stack: Layer[], prefix: string, inherited: Inherited[]) => {
    const here: Inherited[] = [...inherited];
    for (const l of stack) {
      if (l.route) {
        const hs = l.route.stack.map(x => x.handle);
        if (!l.route.methods.get) continue;
        const full = `${prefix}${l.route.path}`;
        const mw = here.filter(m => covers(m.prefix, full));
        const auth = hs.some(isAuth) || mw.some(m => m.auth);
        const limited = hs.some(isLimiter) || mw.some(m => m.limiter);
        if (auth && !limited) out.push(`GET ${full}`);
      } else if (Array.isArray(l.handle?.stack)) {
        walk(l.handle.stack, prefix + mountPrefix(l), here);
      } else {
        const p = prefix + mountPrefix(l);
        here.push({ prefix: p, auth: isAuth(l.handle), limiter: isLimiter(l.handle) });
      }
    }
  };
  walk(root, '', []);
  return [...new Set(out)].sort();
}

/**
 * Signed-in GET routes where one of the per-person limiters runs before the sign-in: with no user yet it counts per address, so
 * the staff of one shop behind one address would share a counter.
 */
export function limitersBeforeSignIn(root: Layer[], perPerson: unknown[]): string[] {
  const out: string[] = [];
  const walk = (stack: Layer[], prefix: string, inherited: Inherited[]) => {
    const here: Inherited[] = [...inherited];
    for (const l of stack) {
      if (l.route) {
        const hs = l.route.stack.map(x => x.handle);
        const at = hs.findIndex(h => perPerson.includes(h));
        if (!l.route.methods.get || at < 0) continue;
        const full = `${prefix}${l.route.path}`;
        const signedIn = here.some(m => m.auth && covers(m.prefix, full));
        if (!signedIn && hs.slice(at).some(isAuth)) out.push(`GET ${full}`);
      } else if (Array.isArray(l.handle?.stack)) {
        walk(l.handle.stack, prefix + mountPrefix(l), here);
      } else {
        const p = prefix + mountPrefix(l);
        here.push({ prefix: p, auth: isAuth(l.handle), limiter: isLimiter(l.handle) });
      }
    }
  };
  walk(root, '', []);
  return out;
}
