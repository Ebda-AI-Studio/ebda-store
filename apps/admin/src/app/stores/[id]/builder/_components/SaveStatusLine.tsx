'use client';

/**
 * The editor's save status. Visible at EVERY width: on a phone it is its own full-width muted line under the top-bar controls
 * (the header wraps), from md up it sits inline at a fixed width. No bare `hidden`: that would hide it on phones.
 * After a save the second line says the draft is not live until Publish; it wraps in RTL.
 */
export function SaveStatusLine({
  state,
  text,
  hint,
}: {
  state: string;
  text: string;
  hint: string;
}) {
  return (
    <span
      role="status"
      className="order-last basis-full text-start text-xs text-muted-foreground md:order-none md:inline md:w-44 md:basis-auto"
      data-testid="save-status"
      data-state={state}
    >
      {text}
      {state === 'saved' && (
        <span
          className="block text-xs leading-snug text-muted-foreground"
          data-testid="save-status-hint"
        >
          {hint}
        </span>
      )}
    </span>
  );
}
