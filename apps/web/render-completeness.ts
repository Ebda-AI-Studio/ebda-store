/**
 * Ruling RENDER-COMPLETE-1: a page rendered with ANY fallback is never stored for other visitors.
 *
 * A storefront render may fall back on purpose (an extra read missed its deadline, an API read failed hard, the design
 * defaulted). The visitor still gets that page, but the shared edge copies (store HTML cache, demo cache) must not keep it,
 * or one slow read would be shown to everyone for minutes and replace a good stored copy.
 *
 * The page streams, so a response header set by the render would come too late (the head is already sent when a late
 * Suspense row falls back). So the signal does not travel in a header: each origin call runs inside a scope (AsyncLocalStorage)
 * that the fallbacks mark, the response is registered against that scope, and the edge layers read it AFTER the body has been
 * fully read, when every row has either rendered or fallen back.
 *
 * Who marks: `fetchWithDeadline` when a deadline fires (through the global hook below, so the Next bundle needs no import of
 * this module), and the Worker's API fetch wrapper when an API read throws or answers 429/5xx.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

interface Scope {
  incomplete: boolean;
}

const als = new AsyncLocalStorage<Scope>();
const byResponse = new WeakMap<Response, Scope>();

/** The global hook the Next bundle calls (it cannot share this module instance with the Worker entry). */
const INCOMPLETE_HOOK = Symbol.for('ebda.render.incomplete');

/** Mark the render that is running now as incomplete. Outside a scope it does nothing. */
export function markIncomplete(): void {
  const scope = als.getStore();
  if (scope) scope.incomplete = true;
}

/** The marker bound to the current scope, for callers that fire later from a timer. Undefined outside a scope. */
function boundMarker(): (() => void) | undefined {
  const scope = als.getStore();
  if (!scope) return undefined;
  return () => {
    scope.incomplete = true;
  };
}
(globalThis as Record<symbol, unknown>)[INCOMPLETE_HOOK] = boundMarker;

/** Run one origin render in its own scope and register the response against it. */
export async function trackRender(render: () => Promise<Response>): Promise<Response> {
  const scope: Scope = { incomplete: false };
  const res = await als.run(scope, render);
  byResponse.set(res, scope);
  return res;
}

/** The new response stands for the same render as `from` (a copy made by a later layer). */
export function carryCompleteness(from: Response, to: Response): Response {
  const scope = byResponse.get(from);
  if (scope && to !== from) byResponse.set(to, scope);
  return to;
}

/**
 * True when no fallback was taken. Read it only AFTER the body has been read to the end. A response with no scope (it did not come
 * from {@link trackRender}) counts as complete: nothing recorded a fallback.
 */
export function renderWasComplete(res: Response): boolean {
  return !(byResponse.get(res)?.incomplete ?? false);
}
