// @vitest-environment jsdom
/**
 * A tick stays in the page's memory. An order that was ticked and then paid, cancelled or pushed off the page by the
 * refresh must lose its tick: "Mark paid" would otherwise act on an order the merchant no longer sees.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { useState } from 'react';
import { renderHook, act, cleanup } from '@testing-library/react';
import { useDropLeftOrders } from '../../apps/orders/src/lib/use-drop-left-orders';

afterEach(cleanup);

type Row = { id: string; open: boolean };
const open = (...ids: string[]): Row[] => ids.map(id => ({ id, open: true }));

function setup() {
  const pageRef = { current: 1 };
  const hook = renderHook(
    ({ rows }: { rows: Row[] }) => {
      const [selected, setSelected] = useState<Set<string>>(new Set());
      useDropLeftOrders(rows, pageRef, o => o.open, setSelected);
      return { selected, setSelected };
    },
    { initialProps: { rows: open('a', 'b') } }
  );
  act(() => hook.result.current.setSelected(new Set(['a', 'b'])));
  return { pageRef, hook, ticked: () => [...hook.result.current.selected] };
}

describe('ticked orders', () => {
  it('keeps the ticks of orders still there and open', () => {
    const { hook, ticked } = setup();
    hook.rerender({ rows: open('c', 'a', 'b') });
    expect(ticked()).toEqual(['a', 'b']);
  });

  it('drops the tick of an order that can no longer be marked paid', () => {
    const { hook, ticked } = setup();
    hook.rerender({ rows: [{ id: 'a', open: false }, ...open('b')] });
    expect(ticked()).toEqual(['b']);
  });

  it('drops the tick of an order that left this page', () => {
    const { hook, ticked } = setup();
    hook.rerender({ rows: open('b') });
    expect(ticked()).toEqual(['b']);
  });

  it('keeps the ticks of another page when the merchant turns the page', () => {
    const { pageRef, hook, ticked } = setup();
    pageRef.current = 2;
    hook.rerender({ rows: open('c') });
    expect(ticked()).toEqual(['a', 'b']);
  });
});
