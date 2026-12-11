import { useEffect, useRef } from 'react';
import { filterUrlSync, replaceFilterUrl } from './products-url-sync';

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
