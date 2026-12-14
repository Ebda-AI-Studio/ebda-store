/**
 * Step-up (TEN-4, Ruling STEP-UP-KEEP-SESSION-1).
 *
 * A credential-class change answered 403 STEP_UP_REQUIRED because the sign-in behind the session is older than 30 minutes.
 * The admin asks the person to confirm it is them IN PLACE (a dialog on the same page), then retries the original request
 * once. Asking never ends the session: no logout, no revoke, no navigation. Cancelling leaves the person signed in on the
 * same page with their form untouched, and the API keeps refusing the guarded action until a fresh sign-in happens.
 *
 * This module is the single-flight coordinator only (no React, no identity calls, no import of api.ts so api.ts can use it).
 * The dialog that does the confirming registers itself as the host (components/auth/StepUpDialog.tsx).
 */

export type StepUpOutcome = 'confirmed' | 'cancelled';

/**
 * The registered dialog: opened with a callback that settles the prompt exactly once. It answers `true` when this call settled
 * the prompt and `false` when the prompt had already ended (the backstop timed it out): the refused request was then given up,
 * so the dialog must say so instead of letting a late confirmation look like it will carry on.
 */
type StepUpHost = (settle: (outcome: StepUpOutcome) => boolean) => void;

let host: StepUpHost | null = null;
let inFlight: Promise<StepUpOutcome> | null = null;
let lastConfirmedAt = 0;

/** Backstop: a prompt nobody answers (dialog gone, tab abandoned) settles as cancelled so later step-ups are never stuck behind it. */
// pq-allow(unused-export): test seam, imported by lib/__tests__/step-up-required.test.ts
export const STEP_UP_PROMPT_TIMEOUT_MS = 10 * 60_000;

/** The dialog calls this on mount; the returned function unregisters it. */
export function registerStepUpHost(h: StepUpHost): () => void {
  host = h;
  return () => {
    if (host === h) host = null;
  };
}

/**
 * Ask the person to confirm it is them. Concurrent callers share ONE prompt and one outcome. `startedAt` is when the refused
 * request was sent: a request that was already in flight when a confirmation succeeded is covered by it (no second prompt).
 * With no dialog mounted the answer is 'cancelled': fail closed, session untouched.
 */
export function requestStepUp(startedAt: number = Date.now()): Promise<StepUpOutcome> {
  if (startedAt <= lastConfirmedAt) return Promise.resolve('confirmed');
  if (inFlight) return inFlight;
  const open = host;
  if (!open) return Promise.resolve('cancelled');
  inFlight = new Promise<StepUpOutcome>(resolve => {
    let settled = false;
    const settle = (outcome: StepUpOutcome): boolean => {
      if (settled) {
        // Late: the person did confirm, so remember it (a button pressed again goes straight through), but the request that was
        // refused has already been answered as cancelled.
        if (outcome === 'confirmed') lastConfirmedAt = Date.now();
        return false;
      }
      settled = true;
      clearTimeout(timer);
      if (outcome === 'confirmed') lastConfirmedAt = Date.now();
      resolve(outcome);
      return true;
    };
    const timer = setTimeout(() => settle('cancelled'), STEP_UP_PROMPT_TIMEOUT_MS);
    open(settle);
  }).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/** A request body that can be sent a second time unchanged (nothing, or text). Streams, files and forms cannot. */
export function bodyIsResendable(body: BodyInit | null | undefined): boolean {
  return body === undefined || body === null || typeof body === 'string';
}

/** Test seam: forget module state. */
// pq-allow(unused-export): test seam, imported by components/auth/StepUpDialog.test.tsx
export function resetStepUpForTests(): void {
  host = null;
  inFlight = null;
  lastConfirmedAt = 0;
}
