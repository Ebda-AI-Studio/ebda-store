/**
 * Store side of the snow effect (SNOW-EFFECT-1216). The component itself (flakes, sizes, the base `snowGate`) is the vendored
 * foundation `snowfall.ts`; this file is what the Store adds: the three theme keys the merchant owns, and a path check that
 * does not trust the shape of the URL.
 *
 * WHY a second gate: the foundation `snowGate` looks at the first two path segments only, so `/shop/en/checkout` (a store on a
 * path prefix, then a locale, then the page) would snow on the checkout. Here the path is NORMALISED first (query, hash, matrix
 * parameters, percent-encoding, case, repeated slashes, `.` and `..`, a file extension) and EVERY segment is checked.
 */
import {
  SNOW_EXCLUDED_SEGMENTS,
  normalizeSnowDensity,
  snowGate,
  type SnowDensity,
} from './foundation/snowfall';

export { SNOW_DENSITIES } from './foundation/snowfall';

/** The path as a list of comparable segments: lower case, decoded, no query / hash / params / extension / dot segments. */
// pq-allow(unused-export): the test seam for the path shapes (tests/unit/snow-gate-1216.test.ts)
export function snowPathSegments(pathname: string): string[] {
  let p = pathname;
  const cut = p.search(/[?#]/);
  if (cut >= 0) p = p.slice(0, cut);
  const out: string[] = [];
  for (const raw of p.split('/')) {
    let seg = raw;
    // A percent-encoded segment (`%63heckout`) is decoded up to twice (a double-encoded one); a bad escape is kept as it is.
    for (let i = 0; i < 2; i++) {
      try {
        seg = decodeURIComponent(seg);
      } catch {
        break;
      }
    }
    // Matrix parameters (`cart;jsessionid=1`) and a file extension (`checkout.html`) do not change which page it is.
    if (seg === '.') continue;
    if (seg === '..') {
      out.pop();
      continue;
    }
    const stop = seg.search(/[;.]/);
    if (stop >= 0) seg = seg.slice(0, stop);
    seg = seg.trim().toLowerCase();
    if (seg) out.push(seg);
  }
  return out;
}

/** Whether any segment of the path is a money or personal page (checkout, cart, account, orders, ...), at any depth. */
// pq-allow(unused-export): the test seam for the excluded pages (tests/unit/snow-gate-1216.test.ts)
export function isSnowExcludedPath(pathname: string): boolean {
  return snowPathSegments(pathname).some(s => SNOW_EXCLUDED_SEGMENTS.has(s));
}

// pq-allow(unused-export): the shape of the exported `storeSnowGate` (declaration emit needs it exported)
export interface StoreSnowInput {
  /** The store theme (`useStoreTheme()`); anything missing or of the wrong type is "off". */
  theme: Record<string, unknown> | null | undefined;
  pathname: string;
  reducedMotion: boolean;
  isPhone: boolean;
}

/** The store's snow decision: the merchant's switch, then the foundation gate on a NORMALISED path, then every segment. */
export function storeSnowGate(input: StoreSnowInput): { show: boolean; density: SnowDensity } {
  const t = input.theme ?? {};
  const density = normalizeSnowDensity(t.snowDensity);
  if (isSnowExcludedPath(input.pathname)) return { show: false, density };
  const show = snowGate({
    enabled: t.snowEnabled === true,
    pathname: '/' + snowPathSegments(input.pathname).join('/'),
    reducedMotion: input.reducedMotion,
    isPhone: input.isPhone,
    onPhones: typeof t.snowOnPhones === 'boolean' ? t.snowOnPhones : undefined,
  });
  return { show, density };
}
