import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react';

/**
 * Takes the tick off an order that can no longer be marked paid, or that left the page being shown (a refresh, a filter on
 * the server). Turning the page keeps the other page's ticks, as before.
 */
export function useDropLeftOrders<T extends { id: string }>(
  orders: readonly T[],
  pageRef: { readonly current: number },
  selectable: (order: T) => boolean,
  setSelected: Dispatch<SetStateAction<Set<string>>>
) {
  const shown = useRef<{ page: number; ids: string[] }>({ page: 1, ids: [] });
  useEffect(() => {
    const before = shown.current;
    const page = pageRef.current;
    shown.current = { page, ids: orders.map(o => o.id) };
    const now = new Map(orders.map(o => [o.id, o]));
    const gone = before.page === page ? before.ids.filter(id => !now.has(id)) : [];
    const closed = orders.filter(o => !selectable(o)).map(o => o.id);
    setSelected(prev => {
      const drop = [...gone, ...closed].filter(id => prev.has(id));
      if (drop.length === 0) return prev;
      const next = new Set(prev);
      for (const id of drop) next.delete(id);
      return next;
    });
    // `selectable` and `setSelected` do not change what was shown; only a new list does
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orders]);
}
