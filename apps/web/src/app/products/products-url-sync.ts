import { useEffect, useRef } from 'react';

/**
 * STORE-QA-50: category / tag / sort live in the query string so the back button works and a filtered list can be
 * shared. Returns the relative URL to `replaceState` to (every other param, the path and the hash kept as they were),
 * or null when the address bar already says the same thing.
 */
export function filterUrlSync(
  currentHref: string,
  state: { category: string; tag: string; sort: string }
): string | null {
  const url = new URL(currentHref);
  const set = (k: string, v: string | null) =>
    v ? url.searchParams.set(k, v) : url.searchParams.delete(k);
  set('category', state.category || null);
  set('tag', state.tag || null);
  set('sort', state.sort && state.sort !== 'default' ? state.sort : null);
  const next = url.pathname + url.search + url.hash;
  const here = new URL(currentHref);
  return next === here.pathname + here.search + here.hash ? null : next;
}

/**
 * Write the filtered address WITHOUT Next's own history markers. Next's app router patches `replaceState` and only tells its
 * router (so `useSearchParams`, a later refresh) about the new address when the state it is given is NOT its own: a state that
 * still carries `__NA` is passed straight through and the router keeps the old address. So the markers are dropped here and
 * Next copies them back itself; any state of our own is kept.
 */
export function replaceFilterUrl(
  history: Pick<History, 'state' | 'replaceState'>,
  next: string
): void {
  const { __NA, _N, __PRIVATE_NEXTJS_INTERNALS_TREE, ...own } = (history.state ?? {}) as Record<
    string,
    unknown
  >;
  void __NA;
  void _N;
  void __PRIVATE_NEXTJS_INTERNALS_TREE;
  history.replaceState(own, '', next);
}

/**
 * Keep the address in step with the filters, from the first CHANGE on. Never on the first load: the filters were just read from that
 * address, and Next patches `replaceState` only after this page's first effects, so a write there (`?sort=default`, `%20` for `+`)
 * loses Next's markers for good and a later Back to this entry reloads the page.
 */
export function useFilterUrl({ category, tag, sort }: Parameters<typeof filterUrlSync>[1]): void {
  const firstRef = useRef({ category, tag, sort });
  const changedRef = useRef(false);
  useEffect(() => {
    const first = firstRef.current;
    if (first.category !== category || first.tag !== tag || first.sort !== sort)
      changedRef.current = true;
    if (!changedRef.current) return;
    const next = filterUrlSync(window.location.href, { category, tag, sort });
    if (next) replaceFilterUrl(window.history, next);
  }, [category, tag, sort]);
}
