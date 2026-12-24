'use client';

import { ReactNode, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * Keeps the message region inside the open window on top, so a message is seen, read out and can be closed.
 * A native modal `<dialog>` is in the browser's top layer: no z-index passes it, and everything outside it is
 * inert. A `aria-modal` window hides what is outside it from screen readers. With no window: the body.
 */
export function ToastAboveWindows({ children }: { children: ReactNode }) {
  const [host, setHost] = useState<HTMLElement | null>(null);

  useEffect(() => {
    const el = document.createElement('div');
    el.style.display = 'contents';
    // native dialogs in the order they opened: the browser draws the last one on top, whatever the DOM order
    let opened: Element[] = [];
    const place = () => {
      const open = Array.from(document.querySelectorAll('dialog[open]')).filter(isModalDialog);
      opened = [...opened.filter(d => open.includes(d)), ...open.filter(d => !opened.includes(d))];
      const target = (opened[opened.length - 1] as HTMLElement | undefined) ?? topAriaModal();
      el.dataset.toastHost = target === document.body ? 'page' : 'window';
      if (el.parentNode !== target) target.appendChild(el);
      // drop the records of our own moves, or the observer would call itself for ever
      observer.takeRecords();
    };
    const observer = new MutationObserver(place);
    place();
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['open', 'aria-modal'],
    });
    setHost(el);
    return () => {
      observer.disconnect();
      el.remove();
    };
  }, []);

  return host ? createPortal(children, host) : null;
}

function isModalDialog(dialog: Element): boolean {
  try {
    return dialog.matches(':modal');
  } catch {
    return true; // a browser without :modal: the admin opens its dialogs with showModal()
  }
}

/** The highest `aria-modal` window that can hold a screen-fixed child; the body when there is none. */
function topAriaModal(): HTMLElement {
  let best = document.body;
  let bestZ = -1;
  for (const w of document.querySelectorAll<HTMLElement>('[aria-modal="true"]')) {
    let z = 0;
    let hidden = false;
    for (let e: HTMLElement | null = w; e; e = e.parentElement) {
      const style = getComputedStyle(e);
      z = Math.max(z, Number.parseInt(style.zIndex, 10) || 0);
      hidden ||= style.display === 'none' || style.visibility === 'hidden';
    }
    if (!hidden && z >= bestZ && holdsFixedChild(w)) {
      best = w;
      bestZ = z;
    }
  }
  return best;
}

/** False when a transform or filter on the window would make `position: fixed` mean "inside this box". */
function holdsFixedChild(parent: HTMLElement): boolean {
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;inset:0;visibility:hidden;pointer-events:none';
  parent.appendChild(probe);
  const box = probe.getBoundingClientRect();
  probe.remove();
  const page = document.documentElement;
  // no layout at all (a test DOM): nothing to measure
  if (!page.clientWidth) return true;
  return (
    Math.abs(box.left) < 2 && Math.abs(box.top) < 2 && Math.abs(box.width - page.clientWidth) < 2
  );
}
