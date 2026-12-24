'use client';

/**
 * The editor's save status. Visible at EVERY width: on a phone it is its own full-width muted line under the top-bar controls
 * (the header wraps), from md up it sits inline at a fixed width. No bare `hidden`: that would hide it on phones.
 * After a save the sentence says the draft is not live until Publish; it wraps in RTL. From md up it stands alone (it starts
 * with "Saved as a draft"), so it fits the 56 px bar.
 */
export function SaveStatusLine({
  state,
  text,
  hint,
}: {
  state: string;
  text: string;
  /** Only while a draft is newer than the live page. */
  hint?: string;
}) {
  const showHint = state === 'saved' && !!hint;
  return (
    <span
      role="status"
      className="order-last basis-full text-start text-xs text-muted-foreground md:order-none md:inline md:w-44 md:basis-auto"
      data-testid="save-status"
      data-state={state}
    >
      <span className={showHint ? 'block md:sr-only' : undefined}>{text}</span>
      {showHint && (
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
