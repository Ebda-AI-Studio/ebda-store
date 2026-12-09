// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, act } from '@testing-library/react';
import { useRef } from 'react';
import { StickyCartTotal } from './StickyCartTotal';

/** One observer per observed element, so a test can report the CTA and the Total row apart. */
const observers: { el: Element; cb: (e: unknown[]) => void }[] = [];
class IO {
  constructor(private cb: (e: unknown[]) => void) {}
  observe(el: Element) {
    observers.push({ el, cb: this.cb });
  }
  disconnect() {}
  unobserve() {}
}
const report = (selector: string, isIntersecting: boolean) =>
  act(() =>
    observers
      .filter(o => o.el.matches(selector))
      .forEach(o => o.cb([{ isIntersecting, target: o.el }]))
  );

function Harness({
  withTotal = true,
  items = 1,
  blocked = false,
}: {
  withTotal?: boolean;
  items?: number;
  blocked?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div>
      {items > 0 && (
        <div ref={ref}>
          {withTotal && <div data-cart-total="">Total 100</div>}
          {blocked ? (
            <button data-cta="button">Checkout</button>
          ) : (
            <a data-cta="button">Checkout</a>
          )}
        </div>
      )}
      <StickyCartTotal
        totalLabel="Total"
        total="EGP 100"
        itemCount={items}
        itemCountLabel="1 item"
        href="/checkout"
        label="Checkout"
        anchorRef={ref}
      />
    </div>
  );
}

afterEach(() => {
  cleanup();
  observers.length = 0;
  vi.unstubAllGlobals();
});

describe('StickyCartTotal waits for the summary Total row too (STOP-2 P2)', () => {
  it('with the total in view and the CTA out of reach it carries the button, never the price twice', () => {
    vi.stubGlobal('IntersectionObserver', IO);
    render(<Harness />);
    report('[data-cart-total]', true); // the total row is on screen
    report('[data-cta]', false); // the CTA is under the tab bar or below the fold
    expect(screen.getByTestId('sticky-cart-total').textContent).toBe('Checkout');
    report('[data-cart-total]', false); // total scrolled away
    expect(screen.getByTestId('sticky-cart-total-value').textContent).toBe('EGP 100');
    report('[data-cta]', true); // the summary's own button is in reach: no second one
    expect(screen.queryByTestId('sticky-cart-total')).toBeNull();
  });
  it('a cart that arrives after the first paint gets the bar too', () => {
    vi.stubGlobal('IntersectionObserver', IO);
    const { rerender } = render(<Harness items={0} />);
    rerender(<Harness items={1} />);
    report('[data-cta]', false);
    expect(screen.getByTestId('sticky-cart-total')).toBeTruthy();
  });
  it('follows the summary when it swaps its button (checkout blocked, then free)', () => {
    vi.stubGlobal('IntersectionObserver', IO);
    const { rerender } = render(<Harness blocked />);
    report('button[data-cta]', false);
    rerender(<Harness />);
    report('a[data-cta]', true); // the new button is in reach: no second one
    expect(screen.queryByTestId('sticky-cart-total')).toBeNull();
  });
  it('a button under the open cookie notice is not in reach; measured again when the notice comes and goes', () => {
    const margins: string[] = [];
    vi.stubGlobal(
      'IntersectionObserver',
      class extends IO {
        constructor(cb: (e: unknown[]) => void, o: { rootMargin: string }) {
          super(cb);
          margins.push(o.rootMargin);
        }
      }
    );
    render(<Harness />);
    expect(margins.at(-1)).toBe('0px 0px -0px 0px');
    const notice = document.createElement('div');
    notice.dataset.cookieBanner = '';
    Object.defineProperty(notice, 'offsetHeight', { value: 96 });
    document.body.append(notice);
    act(() => void window.dispatchEvent(new Event('resize')));
    expect(margins.at(-1)).toBe('0px 0px -96px 0px');
    notice.remove();
    act(() => void window.dispatchEvent(new Event('resize')));
    expect(margins.at(-1)).toBe('0px 0px -0px 0px');
  });
  it('without a tagged total row the CTA rule alone decides', () => {
    vi.stubGlobal('IntersectionObserver', IO);
    render(<Harness withTotal={false} />);
    report('[data-cta]', false);
    expect(screen.getByTestId('sticky-cart-total')).toBeTruthy();
  });
});

describe('never two order buttons together', () => {
  it('asks for ANY part of the cart button on screen, with the bar own band left out', () => {
    const seen: { threshold: number; rootMargin: string; el: Element }[] = [];
    vi.stubGlobal(
      'IntersectionObserver',
      class extends IO {
        constructor(cb: (e: unknown[]) => void, o: { threshold: number; rootMargin: string }) {
          super(cb);
          this.o = o;
        }
        o: { threshold: number; rootMargin: string };
        observe(el: Element) {
          super.observe(el);
          seen.push({ ...this.o, el });
        }
      }
    );
    render(<Harness />);
    const cta = seen.find(s => s.el.matches('[data-cta]'));
    expect(cta?.threshold).toBe(0); // half a button on screen is a button on screen
    expect(cta?.rootMargin).toBe('0px 0px -60px 0px'); // the band the bar covers is not reachable
  });
  it('a half-visible cart button hides the bar; it comes back when the button is fully away', () => {
    vi.stubGlobal('IntersectionObserver', IO);
    render(<Harness />);
    report('[data-cta]', false);
    expect(screen.getByTestId('sticky-cart-total')).toBeTruthy();
    report('[data-cta]', true);
    expect(screen.queryByTestId('sticky-cart-total')).toBeNull(); // removed, so also for keyboard and screen readers
  });
  it('without IntersectionObserver the bar stays', async () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    render(<Harness />);
    expect(await screen.findByTestId('sticky-cart-total')).toBeTruthy();
  });
});
