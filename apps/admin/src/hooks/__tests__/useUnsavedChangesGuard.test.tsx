// @vitest-environment jsdom
/* eslint-disable @next/next/no-html-link-for-pages -- the guard intercepts plain anchors; Link renders one */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';

vi.mock('@/i18n/useT', () => ({ useT: () => (key: string) => key }));
const requestConfirm = vi.fn();
vi.mock('@/hooks/useConfirm', () => ({ requestConfirm: (o: unknown) => requestConfirm(o) }));

import { useUnsavedChangesGuard } from '../useUnsavedChangesGuard';
import { installSilentHistoryBack } from '../silent-history-back';
import { hasUnsavedChanges } from '../unsaved-navigation';

installSilentHistoryBack(); // instrumentation-client.ts does this before the app starts

function Probe({ dirty }: { dirty: boolean }) {
  useUnsavedChangesGuard(dirty);
  return (
    <div>
      <a href="/stores/s1/products" data-testid="other">
        other page
      </a>
      <a href={window.location.pathname + '#top'} data-testid="same">
        same page
      </a>
    </div>
  );
}

const flush = () => new Promise(r => setTimeout(r, 0));

describe('useUnsavedChangesGuard', () => {
  let clicked: string[];
  beforeEach(() => {
    requestConfirm.mockReset();
    clicked = [];
    // jsdom does not navigate; record a click that was let through.
    document.addEventListener('click', e => {
      if (e.defaultPrevented) return;
      const a = (e.target as Element).closest('a');
      if (a) {
        clicked.push(a.getAttribute('href') ?? '');
        e.preventDefault(); // stop jsdom "not implemented: navigation"
      }
    });
  });
  afterEach(() => cleanup());

  it('leaves nothing behind on unmount: a later popstate neither asks nor counts as unsaved', () => {
    const { unmount } = render(<Probe dirty />);
    unmount();
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(requestConfirm).not.toHaveBeenCalled();
    expect(hasUnsavedChanges()).toBe(false);
  });

  it('asks the browser prompt on tab close only while dirty', () => {
    const { rerender } = render(<Probe dirty />);
    const dirtyEvent = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirtyEvent);
    expect(dirtyEvent.defaultPrevented).toBe(true);

    rerender(<Probe dirty={false} />);
    const cleanEvent = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(cleanEvent);
    expect(cleanEvent.defaultPrevented).toBe(false);
  });

  it('blocks an in-app link while dirty, and stays when the merchant declines', async () => {
    requestConfirm.mockResolvedValue(false);
    const { getByTestId } = render(<Probe dirty />);
    fireEvent.click(getByTestId('other'));
    await flush();
    expect(requestConfirm).toHaveBeenCalledTimes(1);
    expect(clicked).toEqual([]);
  });

  it('lets the link through after the merchant confirms leaving', async () => {
    requestConfirm.mockResolvedValue(true);
    const { getByTestId } = render(<Probe dirty />);
    fireEvent.click(getByTestId('other'));
    await flush();
    expect(clicked).toEqual(['/stores/s1/products']);
  });

  it('does not interfere when the form is clean', () => {
    const { getByTestId } = render(<Probe dirty={false} />);
    fireEvent.click(getByTestId('other'));
    expect(requestConfirm).not.toHaveBeenCalled();
    expect(clicked).toEqual(['/stores/s1/products']);
  });

  it('ignores a same-page hash link', () => {
    const { getByTestId } = render(<Probe dirty />);
    fireEvent.click(getByTestId('same'));
    expect(requestConfirm).not.toHaveBeenCalled();
  });

  it('re-arming (autosave toggles dirty) reuses one sentinel entry instead of stacking Back presses', () => {
    const { rerender } = render(<Probe dirty />);
    const len = window.history.length;
    rerender(<Probe dirty={false} />);
    rerender(<Probe dirty />);
    rerender(<Probe dirty={false} />);
    rerender(<Probe dirty />);
    expect(window.history.length).toBe(len);
  });

  it('does not pop history when a navigation replaced the entry after the form went clean', () => {
    vi.useFakeTimers();
    try {
      const back = vi.spyOn(window.history, 'back').mockImplementation(() => {});
      const { rerender } = render(<Probe dirty />);
      rerender(<Probe dirty={false} />);
      // the page switcher: save first, then router.replace to another URL (replaces the sentinel entry)
      window.history.replaceState({}, '', '/stores/s1/builder?x=1');
      vi.advanceTimersByTime(400);
      expect(back).not.toHaveBeenCalled();
      back.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it('the deferred sentinel drop is harmless when the window is already gone (test environment teardown)', () => {
    // The 300 ms timer must outlive the unmount (it drops the parked entry AFTER the page left), so it cannot be cleared there;
    // a test file that ends inside that window tears jsdom down first, and the timer then threw "window is not defined".
    vi.useFakeTimers();
    try {
      const { unmount } = render(<Probe dirty />);
      unmount();
      vi.stubGlobal('window', undefined);
      expect(() => vi.advanceTimersByTime(400)).not.toThrow();
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('after the merchant confirms Leave there is no second (browser) prompt for that exit', async () => {
    requestConfirm.mockResolvedValue(true);
    const { getByTestId } = render(<Probe dirty />);
    fireEvent.click(getByTestId('other'));
    await flush();
    const ev = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
  });

  describe('Back / Forward (the history sentinel)', () => {
    const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
    const path = () => window.location.pathname;
    const isSentinel = () =>
      !!(window.history.state as { __unsavedGuard?: boolean } | null)?.__unsavedGuard;

    // [/prev, /page] then the guard parks a sentinel: [/prev, /page, /page(sentinel)]
    beforeEach(async () => {
      window.history.replaceState(null, '', '/prev');
      window.history.pushState(null, '', '/page');
      await wait(20);
    });

    it('Back while dirty opens the dialog and, on Stay, keeps the page and guards the next Back too', async () => {
      requestConfirm.mockResolvedValue(false);
      render(<Probe dirty />);
      expect(isSentinel()).toBe(true);

      window.history.back();
      await wait(30);
      expect(requestConfirm).toHaveBeenCalledTimes(1);
      expect(path()).toBe('/page');
      expect(isSentinel()).toBe(true); // re-parked

      window.history.back(); // a second Back asks again (not a dead press, not an unguarded exit)
      await wait(30);
      expect(requestConfirm).toHaveBeenCalledTimes(2);
      expect(path()).toBe('/page');
    });

    it('Back then Leave goes to the previous entry, with exactly one prompt', async () => {
      requestConfirm.mockResolvedValue(true);
      render(<Probe dirty />);
      window.history.back();
      await wait(60);
      expect(requestConfirm).toHaveBeenCalledTimes(1);
      expect(path()).toBe('/prev');
    });

    it('after Leave, if the page stays mounted, Back is guarded again (no stuck bypass)', async () => {
      requestConfirm.mockResolvedValueOnce(true).mockResolvedValue(false);
      // a page whose previous entry is the SAME url (soft navigation that keeps the component)
      window.history.back();
      await wait(30);
      window.history.replaceState(null, '', '/page');
      window.history.pushState(null, '', '/page');
      await wait(20);
      render(<Probe dirty />);
      window.history.back();
      await wait(60);
      expect(requestConfirm).toHaveBeenCalledTimes(1);
      window.history.back();
      await wait(60);
      expect(requestConfirm).toHaveBeenCalledTimes(2);
    });

    it('a clean form does not touch history at all', async () => {
      const len = window.history.length;
      render(<Probe dirty={false} />);
      expect(window.history.length).toBe(len);
      expect(isSentinel()).toBe(false);
      window.history.back();
      await wait(30);
      expect(requestConfirm).not.toHaveBeenCalled();
      expect(path()).toBe('/prev');
    });

    it('save then router.push: Back from the new page is not a dead press', async () => {
      const { rerender } = render(<Probe dirty />);
      rerender(<Probe dirty={false} />); // saved
      window.history.pushState(null, '', '/other'); // router.push lands on top of the parked sentinel
      await wait(350); // the deferred cleanup decides the sentinel is stranded
      window.history.back(); // /other -> sentinel (/page) ... skipped ...
      await wait(80);
      expect(path()).toBe('/page');
      expect(isSentinel()).toBe(false); // we are on the real /page entry: the next Back goes to /prev
      window.history.back();
      await wait(60);
      expect(path()).toBe('/prev');
    });

    // #1524 review (finding 1): the parked entry is identified by an id in its own state, not by how long the history is.
    it('edit, save, list, detail: Back to the list, then Back again, has no dead press', async () => {
      const { rerender } = render(<Probe dirty />);
      rerender(<Probe dirty={false} />); // saved
      window.history.pushState(null, '', '/list'); // router.push lands on top of the parked sentinel
      await wait(350); // the deferred cleanup decides the sentinel is stranded
      window.history.pushState(null, '', '/detail'); // one page deeper
      window.history.back();
      await wait(60);
      expect(path()).toBe('/list');
      window.history.back(); // lands on the parked sentinel: skipped to the real /page entry
      await wait(80);
      expect(path()).toBe('/page');
      expect(isSentinel()).toBe(false);
      window.history.back();
      await wait(60);
      expect(path()).toBe('/prev');
    });

    it('the tidy-up after a save is invisible to the router (it would drop a page switch that is on its way)', async () => {
      const router = vi.fn();
      window.addEventListener('popstate', router);
      try {
        const { rerender } = render(<Probe dirty />);
        rerender(<Probe dirty={false} />); // saved
        await wait(400);
        expect(isSentinel()).toBe(false); // tidied up
        expect(path()).toBe('/page');
        expect(router).not.toHaveBeenCalled();

        window.history.back(); // the merchant's own Back is heard, and is not a dead press
        await wait(60);
        expect(path()).toBe('/prev');
        expect(router).toHaveBeenCalledTimes(1);
      } finally {
        window.removeEventListener('popstate', router);
      }
    });

    it('a step back that never arrives does not swallow the merchant’s own Back', async () => {
      const router = vi.fn();
      window.addEventListener('popstate', router);
      const back = vi.spyOn(window.history, 'back').mockImplementationOnce(() => {}); // the browser drops it
      try {
        const { rerender } = render(<Probe dirty />);
        rerender(<Probe dirty={false} />); // saved
        await wait(350);
        expect(back).toHaveBeenCalledTimes(1);
        await wait(1100); // the step is given up
        window.history.back();
        await wait(60);
        expect(router).toHaveBeenCalledTimes(1);
      } finally {
        back.mockRestore();
        window.removeEventListener('popstate', router);
      }
    });

    it('a Back to another address is heard even while the step is still awaited', async () => {
      const router = vi.fn();
      window.addEventListener('popstate', router);
      const back = vi.spyOn(window.history, 'back').mockImplementationOnce(() => {});
      try {
        const { rerender } = render(<Probe dirty />);
        rerender(<Probe dirty={false} />); // saved
        await wait(350);
        expect(back).toHaveBeenCalledTimes(1);
        window.history.go(-2);
        await wait(60);
        expect(path()).toBe('/prev');
        expect(router).toHaveBeenCalledTimes(1);
      } finally {
        back.mockRestore();
        window.removeEventListener('popstate', router);
      }
    });

    it.each(['replaceState', 'pushState'] as const)(
      'a page switch the router finishes (%s) while the step is on its way: the address stays the new page',
      async how => {
        const router = vi.fn();
        window.addEventListener('popstate', router);
        const realBack = window.history.back.bind(window.history);
        const back = vi.spyOn(window.history, 'back').mockImplementationOnce(() => {
          realBack();
          window.history[how]({ next: true }, '', '/switched');
        });
        try {
          const { rerender } = render(<Probe dirty />);
          rerender(<Probe dirty={false} />); // saved
          await wait(400);
          expect(path()).toBe('/switched');
          expect(window.history.state).toEqual({ next: true });
          expect(router).not.toHaveBeenCalled();
        } finally {
          back.mockRestore();
          window.removeEventListener('popstate', router);
        }
      }
    );

    it('an edit in the instant of the tidy-up is guarded: no dialog by itself, and Back asks', async () => {
      requestConfirm.mockResolvedValue(false);
      const { rerender } = render(<Probe dirty />);
      const realBack = window.history.back.bind(window.history);
      const back = vi.spyOn(window.history, 'back').mockImplementationOnce(() => {
        realBack(); // lands a moment later; the edit comes first
        rerender(<Probe dirty />);
      });
      rerender(<Probe dirty={false} />); // saved
      await wait(400);
      back.mockRestore();
      expect(requestConfirm).not.toHaveBeenCalled();
      expect(isSentinel()).toBe(true);
      window.history.back();
      await wait(60);
      expect(requestConfirm).toHaveBeenCalledTimes(1);
      expect(path()).toBe('/page');
    });

    // A reload keeps history.state, so the page comes back ON a sentinel the previous page load parked.
    // Each test below is a NEW document load: the guard module is loaded again, so its once-per-load state starts fresh.
    describe('a document load that starts on a sentinel (reload) and the mounts after it', () => {
      let Fresh: (p: { dirty: boolean }) => React.ReactElement;
      beforeEach(async () => {
        vi.resetModules();
        const { useUnsavedChangesGuard: guard } = await import('../useUnsavedChangesGuard');
        Fresh = function FreshProbe({ dirty }: { dirty: boolean }) {
          guard(dirty);
          return <div />;
        };
      });

      const stale = async () => {
        window.history.pushState({ __unsavedGuard: true }, '', '/page'); // what a reload leaves behind
        await wait(20);
      };

      it('first Back from the reloaded, still clean page is not a dead press', async () => {
        await stale();
        render(<Fresh dirty={false} />);
        window.history.back();
        await wait(80);
        expect(requestConfirm).not.toHaveBeenCalled();
        expect(path()).toBe('/prev');
      });

      it('after a reload an edit is guarded: Stay keeps the page, Leave goes back once', async () => {
        await stale();
        requestConfirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        const { rerender } = render(<Fresh dirty={false} />);
        rerender(<Fresh dirty />); // the merchant edits after the reload
        window.history.back();
        await wait(40);
        expect(requestConfirm).toHaveBeenCalledTimes(1);
        expect(path()).toBe('/page'); // Stay
        window.history.back();
        await wait(80);
        expect(requestConfirm).toHaveBeenCalledTimes(2);
        expect(path()).toBe('/prev'); // Leave
      });

      it('a reload that restores the unsaved changes: Back asks on the first press', async () => {
        await stale();
        requestConfirm.mockResolvedValue(true);
        render(<Fresh dirty />);
        window.history.back();
        await wait(80);
        expect(requestConfirm).toHaveBeenCalledTimes(1);
        expect(path()).toBe('/prev');
      });

      // Review of #1524: the reload check used to run on EVERY clean mount that found a sentinel.
      it('leave a dirty form, then Back: the form is shown, not the page before it', async () => {
        const { rerender, unmount } = render(<Fresh dirty />); // first mount of this load: not on a sentinel
        rerender(<Fresh dirty={false} />); // saved
        window.history.pushState(null, '', '/other'); // router.push lands on top of the parked sentinel
        await wait(350); // the stranded sentinel is noticed, the skip is armed
        unmount(); // the form page is replaced by /other
        // Back from /other lands on the sentinel; the router re-mounts the form BEFORE the skip's own step arrives
        const remount = () => {
          if (
            path() === '/page' &&
            !!(window.history.state as { __unsavedGuard?: boolean } | null)?.__unsavedGuard
          ) {
            window.removeEventListener('popstate', remount);
            render(<Fresh dirty={false} />);
          }
        };
        window.addEventListener('popstate', remount);
        window.history.back();
        await wait(120);
        window.removeEventListener('popstate', remount);
        expect(requestConfirm).not.toHaveBeenCalled();
        expect(path()).toBe('/page'); // the form, not /prev
      });

      it('"Undo changes" with a quick refetch: a later Back from the next page still lands on this page', async () => {
        const { rerender, unmount } = render(<Fresh dirty />);
        rerender(<Fresh dirty={false} />); // Undo changes: clean again
        unmount(); // the refetch shows a skeleton: the bar unmounts...
        await wait(100); // ...and the page is back in under 300 ms, clean, on the still-parked sentinel
        render(<Fresh dirty={false} />);
        await wait(400); // the tidy-up drops the sentinel
        window.history.pushState(null, '', '/other'); // the merchant goes on to another page
        window.history.back();
        await wait(120);
        expect(path()).toBe('/page'); // not skipped to /prev
      });

      it('the skip is for the parked entry only: after the merchant went to B and came back to the page by a link, Back from C lands on the page (#1524 finding 2)', async () => {
        await stale();
        render(<Fresh dirty={false} />); // reload-armed on the leftover sentinel
        window.history.pushState({ nextRouter: 1 }, '', '/b'); // the merchant goes to page B
        window.history.pushState({ nextRouter: 2 }, '', '/page'); // and back to the page by a link: a NEW entry, same URL
        window.history.pushState({ nextRouter: 3 }, '', '/c');
        window.history.back();
        await wait(120);
        expect(path()).toBe('/page'); // not skipped to /b
      });
    });
  });
});
