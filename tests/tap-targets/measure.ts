/**
 * Hit-area measurement shared by the tap-target guard (storefront-tap-targets.spec.ts) and the before/after sheet script.
 *
 * `measureTapTargets(page)` runs in the page and returns every interactive element whose hit area is under `min` px
 * in height OR width. The hit area is MEASURED, not read off the box: for a small element the page probes
 * `document.elementFromPoint` along the element's centre lines, so a `::before` / `::after` hit-area extension counts
 * exactly as far as it really catches a tap (and an overlapping neighbour really takes taps away).
 */
import type { Page } from '@playwright/test';

export interface TapFinding {
  /** Short, stable description: tag + role + visible text or aria-label (trimmed). */
  label: string;
  /** Short selector-ish path (tag.class chain), for the allow-list and the report. */
  path: string;
  width: number;
  height: number;
  hitWidth: number;
  hitHeight: number;
  /** Set when the element is exempt by a structural rule; the reason is the rule's name. */
  exempt?: string;
}

export const MIN_TAP = 44;

/** The selector measureTapTargets walks (pinned equal to the one inside it by tests/unit/tap-measure-count.test.ts). */
export const CONTROL_SELECTOR =
  'a[href], button, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="radio"], [role="switch"], input:not([type="hidden"]), select, textarea, summary, label[for]';

/**
 * How many interactive controls are actually rendered on the page (same selector, visible box). The guard asserts this is above 0 per
 * page: a blank or error-shell page measures zero offenders and would otherwise pass (register row 805).
 */
export async function countTapTargets(page: Page): Promise<number> {
  return page.evaluate(sel => {
    return Array.from(document.querySelectorAll<HTMLElement>(sel)).filter(el => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      const cs = getComputedStyle(el);
      return cs.visibility !== 'hidden' && cs.display !== 'none';
    }).length;
  }, CONTROL_SELECTOR);
}

export async function measureTapTargets(
  page: Page,
  min = MIN_TAP,
  /** Only controls inside an element matching this selector (the 48 px one-handed controls); default the whole page. */
  scope?: string
): Promise<TapFinding[]> {
  // tsx/esbuild `keepNames` wraps inner functions in a `__name` helper that does not exist in the page.
  await page.evaluate('window.__name = window.__name || ((f) => f)');
  return page.evaluate(
    ([min, scope]) => {
      const SELECTOR =
        'a[href], button, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="radio"], [role="switch"], input:not([type="hidden"]), select, textarea, summary, label[for]';
      const describe = (el: Element) => {
        const t = ((el as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim().slice(0, 40);
        const a =
          el.getAttribute('aria-label') ||
          el.getAttribute('title') ||
          el.getAttribute('placeholder') ||
          '';
        const href = el.getAttribute('href');
        return `${el.tagName.toLowerCase()}${el.getAttribute('role') ? `[role=${el.getAttribute('role')}]` : ''} "${t || a || (href ? href.slice(0, 30) : '')}"`;
      };
      const pathOf = (el: Element) => {
        const parts: string[] = [];
        let cur: Element | null = el;
        for (let i = 0; cur && i < 3; i++, cur = cur.parentElement) {
          const cls = (typeof cur.className === 'string' ? cur.className : '')
            .split(/\s+/)
            .filter(Boolean)
            .slice(0, 2)
            .join('.');
          parts.unshift(cur.tagName.toLowerCase() + (cls ? `.${cls}` : ''));
        }
        return parts.join(' > ');
      };
      const visible = (el: HTMLElement, r: DOMRect) => {
        if (r.width === 0 || r.height === 0) return false;
        // The demo showroom's look switcher exists only on `is_demo` stores; no shopper of a real store ever sees it.
        if (el.closest('[data-demo-look-bar]')) return false;
        const cs = getComputedStyle(el);
        if (cs.visibility === 'hidden' || cs.display === 'none' || cs.pointerEvents === 'none')
          return false;
        // sr-only / skip-link: clipped to ~1px
        if (r.width <= 2 && r.height <= 2) return false;
        for (let p: HTMLElement | null = el; p; p = p.parentElement) {
          const s = getComputedStyle(p);
          if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
          if (p.getAttribute('aria-hidden') === 'true' && !p.matches('a,button')) return false;
        }
        return true;
      };
      /** An inline text link inside running copy: the one structural exemption (WCAG 2.5.8 inline exception). */
      const inlineInCopy = (el: HTMLElement) => {
        // Only an <a> inside a <p> of prose (a button is never exempt), and never a consent control (cookie banner / preferences modal).
        if (el.tagName !== 'A') return false;
        if (el.closest('[data-cookie-banner], [data-cookie-modal], [data-consent]')) return false;
        if (el.parentElement?.tagName !== 'P') return false;
        // prose = the <p> also carries at least two words of its own text around the link (a bare link in a <p> is not a sentence)
        if (!getComputedStyle(el).display.startsWith('inline')) return false;
        const parent = el.parentElement;
        if (!parent) return false;
        let siblingText = 0;
        parent.childNodes.forEach(n => {
          if (n.nodeType === Node.TEXT_NODE)
            siblingText += (n.textContent || '').trim().split(/\s+/).filter(Boolean).length;
        });
        return siblingText >= 2;
      };
      /** Contiguous hit extent through the element along `axis`, best of three probe lines (25 / 50 / 75 %): a wrapped inline link has holes at its centre. */
      const probe = (el: HTMLElement, r: DOMRect, axis: 'x' | 'y') => {
        const hits = (x: number, y: number) => {
          if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) return false;
          const hit = document.elementFromPoint(x, y);
          return !!hit && (hit === el || el.contains(hit));
        };
        const reach = 60;
        let best = 1;
        for (const frac of [0.25, 0.5, 0.75]) {
          const cx = r.left + r.width * (axis === 'x' ? 0.5 : frac);
          const cy = r.top + r.height * (axis === 'y' ? 0.5 : frac);
          let lo = 0;
          let hi = 0;
          for (let d = 0; d <= reach; d++) {
            if (!(axis === 'x' ? hits(cx - d, cy) : hits(cx, cy - d))) break;
            lo = d;
          }
          for (let d = 1; d <= reach; d++) {
            if (!(axis === 'x' ? hits(cx + d, cy) : hits(cx, cy + d))) break;
            hi = d;
          }
          if (hits(cx, cy)) best = Math.max(best, lo + hi + 1);
        }
        return best;
      };

      const out: Array<Record<string, unknown>> = [];
      const seen = new Set<Element>();
      for (const el of Array.from(document.querySelectorAll<HTMLElement>(SELECTOR))) {
        if (seen.has(el)) continue;
        if (scope && !el.closest(scope as string)) continue;
        seen.add(el);
        // A label that wraps/targets a control already counted via the control is judged on its own box too.
        let r = el.getBoundingClientRect();
        if (!visible(el, r)) continue;
        if (r.width >= min && r.height >= min) continue;
        // A checkbox/radio inside a wrapping <label>: the whole label row is the tap target and is measured as such.
        if (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA') {
          const wrap = el.closest('label');
          if (wrap) {
            const wr = wrap.getBoundingClientRect();
            if (wr.width >= min && wr.height >= min) continue;
          }
        }
        // A caption <label for=...>: the tap lands on the control it names, which is measured on its own box.
        // The control it names is measured on its own box (so an undersized control is still reported, once, as itself).
        if (el.tagName === 'LABEL') {
          const ctl = (el as HTMLLabelElement).control;
          if (ctl && !el.contains(ctl)) continue;
        }
        el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        r = el.getBoundingClientRect();
        // A title link under a card's stretched whole-card link: a tap on it lands on the covering link, which
        // goes to the same place and is measured on its own box. Judged there, not here.
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        if (top && top !== el && !el.contains(top)) {
          if (el.tagName === 'A') {
            const cover = top.closest('a[href]');
            if (cover && (cover as HTMLAnchorElement).href === (el as HTMLAnchorElement).href) {
              const cr = cover.getBoundingClientRect();
              if (cr.width >= min && cr.height >= min) continue;
            }
          }
          // Behind an open modal drawer / dialog: not tappable at all in that state, so not a hit-area question.
          // Only a modal layer counts (open <dialog> or aria-modal=true); the sticky header, bottom tab bar and cookie banner do not.
          if (top.closest('dialog[open], [aria-modal="true"]')) continue;
        }
        const hitWidth = r.width >= min ? r.width : probe(el, r, 'x');
        const hitHeight = r.height >= min ? r.height : probe(el, r, 'y');
        if (hitWidth >= min && hitHeight >= min) continue;
        out.push({
          label: describe(el),
          path: pathOf(el),
          width: Math.round(r.width),
          height: Math.round(r.height),
          hitWidth: Math.round(hitWidth),
          hitHeight: Math.round(hitHeight),
          exempt: inlineInCopy(el) ? 'inline text link in running copy' : undefined,
        });
      }
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
      return out;
    },
    [min, scope] as [number, string | undefined]
  ) as Promise<TapFinding[]>;
}
