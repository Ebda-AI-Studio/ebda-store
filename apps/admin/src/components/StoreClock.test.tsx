// @vitest-environment jsdom
/** Register 3812: the store pages take the zone of the store being viewed, and give it back on leaving. */
import { cleanup, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { storeTimeZone } from '../lib/store-time';
import { StoreClock } from './StoreClock';

const state = vi.hoisted(() => ({
  stores: [] as Array<{ id: string; name: string; timezone?: string }>,
}));
vi.mock('../contexts/StoreContext', () => ({
  useStore: () => ({ stores: state.stores, isLoading: false }),
}));
vi.mock('../hooks/useCurrentStore', () => ({ useCurrentStore: () => ({ store: null }) }));

function Zone() {
  return <span>{storeTimeZone()}</span>;
}

afterEach(cleanup);

describe('StoreClock', () => {
  it("renders the pages on the viewed store's zone, not another store's, and resets on leaving", () => {
    state.stores = [
      { id: 'a', name: 'A', timezone: 'Asia/Dubai' },
      { id: 'b', name: 'B', timezone: 'Asia/Riyadh' },
    ];
    const view = render(
      <StoreClock storeId="a">
        <Zone />
      </StoreClock>
    );
    expect(screen.getByText('Asia/Dubai')).toBeTruthy();
    view.unmount();
    expect(storeTimeZone()).toBe('Africa/Cairo');
  });

  it("a page's first effect already runs on a zone that arrived after mount", () => {
    const seen: string[] = [];
    function Fetcher() {
      useEffect(() => {
        seen.push(storeTimeZone());
      }, []);
      return null;
    }
    const page = () => (
      <StoreClock storeId="a">
        <Fetcher />
      </StoreClock>
    );
    state.stores = [];
    const view = render(page());
    state.stores = [{ id: 'a', name: 'A', timezone: 'Asia/Dubai' }];
    view.rerender(page());
    expect(seen).toEqual(['Africa/Cairo', 'Asia/Dubai']);
  });

  it('falls back to Cairo when the store has no zone', () => {
    state.stores = [{ id: 'a', name: 'A' }];
    render(
      <StoreClock storeId="a">
        <Zone />
      </StoreClock>
    );
    expect(screen.getByText('Africa/Cairo')).toBeTruthy();
  });
});
