import { scrubHistoryEntryQuery } from './sentry-url-scrub';

/** The few browser members used here: this package is built without the DOM lib. */
interface BrowserLike {
  history: {
    state: unknown;
    replaceState(data: unknown, unused: string, url?: string | null): void;
  };
  location: { pathname: string; search: string };
  setTimeout(fn: () => void, ms: number): unknown;
}
const browser = (): BrowserLike => globalThis as unknown as BrowserLike;

/**
 * Replacing the address bar next to Next's app router (storefront and admin emailed one-time links): the page's mount effect
 * runs BEFORE the router installs its patch of `history.replaceState`, and the router keeps its own entry in `history.state`
 * (`__NA`, the tree, the rendered query). Done naively the entry is lost (Back leaves the wrong screen), the router still
 * believes the old address (a later `router.refresh()` writes the token back into the bar) and the old query stays in the entry.
 */

/** The history state without the router's own keys: what an app puts there itself (a marker). */
function ownHistoryState(): Record<string, unknown> {
  const own = { ...((browser().history.state ?? {}) as Record<string, unknown>) };
  delete own.__NA;
  delete own._N;
  delete own.__PRIVATE_NEXTJS_INTERNALS_TREE;
  return own;
}

/**
 * Hand the router the address: true once Next's `replaceState` patch took it (the entry now carries `__NA` again), or when
 * there was no router entry to lose. Next's patch skips a state that is its own (`__NA` / `_N`), so the state given here has
 * none of those keys: the patch copies its entry into it and updates `usePathname`, `useSearchParams` and the canonical URL
 * the router writes back on a refresh. Without the patch the browser stores the state as given, so it is put back at once.
 */
function adoptAddress(url: string): boolean {
  const before = browser().history.state as { __NA?: boolean } | null;
  browser().history.replaceState(ownHistoryState(), '', url);
  const after = browser().history.state as { __NA?: boolean } | null;
  if (!before?.__NA || after?.__NA) return true;
  browser().history.replaceState(before, '', url); // no patch yet: keep Next's entry, so Back and a traversal still work
  return false;
}

/**
 * Replace the address bar (no navigation) next to Next's app router, in whatever order the effects ran. Without the patch the
 * entry is kept and the router adopts the address as soon as the patch is there. `oldSearch` is the query the address held:
 * the router keeps it (the token, an email address) in the entry too, so it is swapped for the clean one once adopted.
 */
export function replaceAddressBar(url: string, oldSearchGiven = ''): void {
  // A newer call (the language switch passes no old query) must not drop the clean-up the earlier call still owes: while its
  // timers are pending, its old query is carried forward for the same page (the language prefix is not part of it).
  const path = pageOf(url);
  const oldSearch =
    oldSearchGiven || (pending.size > 0 && carried?.path === path ? carried.search : '');
  carried = oldSearch ? { path, search: oldSearch } : null;
  cancelPending();
  const newSearch = url.includes('?') ? url.slice(url.indexOf('?')) : '';
  const later = (fn: () => void, ms: number) => {
    const id = browser().setTimeout(() => {
      pending.delete(id);
      if (stillHere(url)) fn();
    }, ms);
    pending.add(id);
  };
  const adopted = () => {
    if (!adoptAddress(url)) return false;
    scrubHistoryEntryQuery(oldSearch, newSearch);
    // the router re-renders for the new address and writes its entry once more from the tree it still held: sweep again as it settles
    for (const ms of [0, 50, 150, 400, 1000])
      later(() => scrubHistoryEntryQuery(oldSearch, newSearch), ms);
    return true;
  };
  if (adopted()) return;
  let tries = 0;
  const retry = () => {
    if (adopted() || ++tries >= 40) return;
    later(retry, 25);
  };
  later(retry, 0);
}

/** Timers of the latest call: a newer call clears them, and each does nothing once the page or the visit is gone. */
const pending = new Set<unknown>();
/** The old query the pending timers still have to clean out of the history entry. */
let carried: { path: string; search: string } | null = null;
function cancelPending(): void {
  const b = browser();
  for (const id of pending)
    (b as unknown as { clearTimeout?: (id: unknown) => void }).clearTimeout?.(id);
  pending.clear();
}
/** True while there is still a page at this address (a torn-down page has no history or location; the visit may have moved on). */
function stillHere(url: string): boolean {
  const b = browser();
  return !!b.history && !!b.location && b.location.pathname + b.location.search === url;
}

/** The page of an address without its query and without the `/ar` or `/en` prefix: a language switch changes only the prefix. */
function pageOf(url: string): string {
  return url.split('?')[0].replace(/^\/(?:ar|en)(?=\/|$)/, '') || '/';
}
