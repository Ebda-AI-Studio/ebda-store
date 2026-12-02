/**
 * TEN-4 step-up for assistant tools. The HTTP routes of credential-class and money-out changes run `requireRecentLogin`; a tool that does
 * the same thing through the assistant must not be a way around it. Same rule, same window: both call `isLoginRecent`
 * (lib/step-up.ts, the single definition behind `requireRecentLogin`). `ctx.authTime` is the session token's `auth_time`; absent = stale.
 *
 * Three enforcement points, all through this file:
 *   1. tool `preview` (kit.ts)  -> no card is built; the turn route answers 403 STEP_UP_REQUIRED (the engine hides a preview throw behind `tool_failed`);
 *   2. the confirm / apply / undo ROUTES -> the same 403 STEP_UP_REQUIRED the admin already turns into one visible re-login, approval not burned;
 *   3. tool `apply` (kit.ts)    -> defence in depth: nothing reaches the service with a stale sign-in whatever path got there.
 */
import type { TurnCtx } from '@ebda/shared/smart-layer';
import { AppError } from '../middleware/error-handler';
import { isLoginRecent } from '../lib/step-up';

const STEP_UP_MESSAGE = {
  ar: 'عشان تأكّد العملية دي لازم تسجّل دخول تاني (تسجيل الدخول بتاعك قديم). سجّل دخول وبعدين اطلب العملية تاني، ومحصلش أي تغيير.',
  en: 'To confirm this change, please sign in again (your sign-in is too old). Sign in, then ask again. Nothing was changed.',
};

/** Thrown by a step-up tool when the session's interactive sign-in is missing or older than the step-up window. */
// pq-allow(unused-export): test seam, imported by tests/unit/assistant-tools-step-up.test.ts
export class StepUpRequired extends Error {
  readonly code = 'STEP_UP_REQUIRED';
  constructor() {
    super(`STEP_UP_REQUIRED: ${STEP_UP_MESSAGE.ar} / ${STEP_UP_MESSAGE.en}`);
    this.name = 'StepUpRequired';
  }
}

/** The turn context plus the session's `auth_time` (kept out of the vendored foundation `TurnCtx`; absent = stale). */
export type SessionTurnCtx = TurnCtx & {
  authTime?: number;
  /** Set when a step-up tool refused this turn's session. The engine turns any preview throw into a generic `tool_failed`, so the turn route reads this flag and answers the real 403 STEP_UP_REQUIRED. */
  stepUpRefused?: boolean;
};

export const hasRecentLogin = (ctx: TurnCtx): boolean =>
  isLoginRecent((ctx as SessionTurnCtx).authTime);

/** Throws `StepUpRequired` unless the session's sign-in is fresh. The ONE check every step-up assistant tool runs. */
export function assertRecentLogin(ctx: TurnCtx): void {
  if (hasRecentLogin(ctx)) return;
  (ctx as SessionTurnCtx).stepUpRefused = true; // same ctx object the engine passes to every tool call of the turn
  throw new StepUpRequired();
}

/** The route-level refusal: byte-for-byte the error `requireRecentLogin` raises, so the admin client reacts the same way. */
export const stepUpAppError = (): AppError =>
  new AppError(403, 'STEP_UP_REQUIRED', 'Sign in again to confirm this change', { stepUp: true });
