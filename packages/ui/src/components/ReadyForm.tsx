'use client';

import {
  createContext,
  forwardRef,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ButtonHTMLAttributes,
  type FormHTMLAttributes,
} from 'react';
import { PAGE_NOT_READY_COPY, PAGE_NOT_READY_PATH } from '@ebda/shared';

/**
 * The ONE form element for anything a person types about themselves (ruling: tests/unit/forms-ready-guard.test.ts).
 *
 * The server sends the form before the page's script runs. Until then:
 *  - the form is `method="post"` to a page that reads nothing and says what to do (PAGE_NOT_READY_PATH);
 *  - its submit buttons are really `disabled`, so neither a tap nor Enter sends it. They look the same as when ready;
 *  - typing, autofill and password managers work, and what was typed is handed to React when the script starts;
 *  - if the script does not start, a sentence appears (CSS only, inline, so it needs no other file).
 */
const noop = () => () => {};
const WaitingContext = createContext(false);

/** False in the server's HTML and while hydrating, true from then on (and at once for a form that opens later). */
export function usePageReady(): boolean {
  return useSyncExternalStore(
    noop,
    () => true,
    () => false
  );
}

/**
 * `disabled` for a button, read by both `Button` components. A submit button in a ReadyForm, or one that names its form
 * (`form="..."`, so it stands outside it), is disabled until the page is ready; every other button keeps its own value.
 */
export function useSubmitDisabled(button: { type?: string; form?: string; disabled?: boolean }): {
  disabled: boolean | undefined;
  'data-waiting'?: '';
} {
  const inWaitingForm = useContext(WaitingContext);
  const ready = usePageReady();
  // A <button> without a type is a submit button.
  const submits = (button.type ?? 'submit') === 'submit';
  const waiting = submits && (inWaitingForm || (!!button.form && !ready));
  return waiting && !button.disabled
    ? { disabled: true, 'data-waiting': '' }
    : { disabled: button.disabled };
}

/** A plain `<button type="submit">` that waits with its ReadyForm, for an app without a `Button` component. */
export const ReadySubmit = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement>>(
  ({ disabled, ...props }, ref) => (
    <button
      {...props}
      ref={ref}
      type="submit"
      {...useSubmitDisabled({ type: 'submit', form: props.form, disabled })}
    />
  )
);
ReadySubmit.displayName = 'ReadySubmit';

// The sentence follows <html lang>, so no form has to pass its language (and it needs no script to do so).
const WAITING_CSS =
  '[data-waiting]{opacity:1!important}' +
  'html[lang^=ar] form [data-l=en],html:not([lang^=ar]) form [data-l=ar]{display:none}' +
  '@keyframes page-not-ready{to{visibility:visible;max-height:20rem;padding-top:1rem}}' +
  '.page-not-ready{visibility:hidden;max-height:0;margin:0!important;overflow:hidden;font-size:.875rem;line-height:1.6;' +
  'animation:page-not-ready 1ms linear 6s forwards!important}';

type Typed = { el: HTMLInputElement | HTMLTextAreaElement; value: string };
type Tracked = { _valueTracker?: { setValue(value: string): void } };

function readTyped(form: HTMLFormElement): { texts: Typed[]; ticks: HTMLInputElement[] } {
  const texts: Typed[] = [];
  const ticks: HTMLInputElement[] = [];
  for (const el of Array.from(form.elements)) {
    if (el instanceof HTMLTextAreaElement) {
      if (el.value !== el.defaultValue) texts.push({ el, value: el.value });
    } else if (el instanceof HTMLInputElement) {
      if (el.type === 'checkbox' || el.type === 'radio') {
        if (el.checked !== el.defaultChecked) ticks.push(el);
      } else if (el.type !== 'file' && el.type !== 'hidden' && el.value !== el.defaultValue) {
        texts.push({ el, value: el.value });
      }
    }
  }
  return { texts, ticks };
}

/** React keeps early text on screen but not in state, and the next render would erase it: tell React it was typed. */
function replayTyped({ texts, ticks }: ReturnType<typeof readTyped>): void {
  for (const { el, value } of texts) {
    if (!el.isConnected) continue;
    if (el.value !== value) el.value = value;
    (el as Tracked)._valueTracker?.setValue('');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
  for (const el of ticks) {
    if (!el.isConnected) continue;
    el.checked = el.defaultChecked;
    el.click();
  }
}

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

type ReadyFormProps = Omit<FormHTMLAttributes<HTMLFormElement>, 'method' | 'action'> & {
  /** A search box with no button: the waiting sentence speaks of search. */
  searchOnly?: boolean;
};

export const ReadyForm = forwardRef<HTMLFormElement, ReadyFormProps>(
  ({ children, searchOnly, ...props }, ref) => {
    const waiting = searchOnly ? 'waitingSearch' : 'waiting';
    const ready = usePageReady();
    const [startedWaiting] = useState(!ready);
    const marker = useRef<HTMLInputElement>(null);

    useIsoLayoutEffect(() => {
      const form = marker.current?.form;
      if (!startedWaiting || !form) return;
      const typed = readTyped(form);
      // After this commit, so that each field's own handler sees the state the previous one left.
      queueMicrotask(() => replayTyped(typed));
    }, [startedWaiting]);

    return (
      <form {...props} ref={ref} method="post" action={PAGE_NOT_READY_PATH}>
        <WaitingContext.Provider value={!ready}>{children}</WaitingContext.Provider>
        {/* After the fields: a first child here would get the form's own spacing (`space-y-*`) pushed under it. */}
        <input ref={marker} type="hidden" hidden />
        {!ready && (
          <>
            <style>{WAITING_CSS}</style>
            <p className="page-not-ready">
              <span data-l="ar">{PAGE_NOT_READY_COPY.ar[waiting]}</span>
              <span data-l="en">{PAGE_NOT_READY_COPY.en[waiting]}</span>
            </p>
            <noscript>
              <p className="page-no-script">
                <span data-l="ar">{PAGE_NOT_READY_COPY.ar.noScript}</span>
                <span data-l="en">{PAGE_NOT_READY_COPY.en.noScript}</span>
              </p>
            </noscript>
          </>
        )}
      </form>
    );
  }
);

ReadyForm.displayName = 'ReadyForm';
