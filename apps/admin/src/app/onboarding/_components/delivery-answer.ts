import { ONE_DELIVERY_PRICE_MAX, minorToDecimalString, tryToMinor } from '@ebda/shared';
import type { DeliveryChoice } from './types';

/** The delivery question as typed: nothing chosen yet, and the amount exactly as the merchant wrote it. */
export interface DeliveryDraft {
  mode: '' | 'one_price' | 'free';
  amount: string;
}

/** The body of PUT /onboarding/stores/:storeId/delivery. */
export type DeliveryBody = { mode: 'free' } | { mode: 'one_price'; feeMinor: number };

/** Why the answer cannot be saved; each one is a key of `onboarding.flow.payment.delivery`. */
type DeliveryProblem =
  | 'chooseOne'
  | 'amountMissing'
  | 'amountInvalid'
  | 'amountZero'
  | 'amountTooBig';

/** Pounds as typed (Arabic or Latin digits) to whole piasters, without float math. */
export function readDeliveryDraft(
  draft: DeliveryDraft
): { body: DeliveryBody } | { problem: DeliveryProblem } {
  if (draft.mode === '') return { problem: 'chooseOne' };
  if (draft.mode === 'free') return { body: { mode: 'free' } };
  if (draft.amount.trim() === '') return { problem: 'amountMissing' };
  const feeMinor = tryToMinor(draft.amount);
  if (feeMinor === null || feeMinor < 0) return { problem: 'amountInvalid' };
  if (feeMinor === 0) return { problem: 'amountZero' };
  if (feeMinor > ONE_DELIVERY_PRICE_MAX) return { problem: 'amountTooBig' };
  return { body: { mode: 'one_price', feeMinor } };
}

const savedAs = (saved: DeliveryChoice): DeliveryDraft =>
  saved.mode === 'one_price'
    ? { mode: 'one_price', amount: minorToDecimalString(saved.feeMinor) }
    : { mode: saved.mode === 'free' ? 'free' : '', amount: '' };

/** Not saved yet: survives Back (the step unmounts) and, where the browser allows it, a reload of this tab. */
const memory = new Map<string, DeliveryDraft>();
const keyOf = (storeId: string) => `ebda.setup.delivery.${storeId}`;

export function loadDeliveryDraft(storeId: string, saved: DeliveryChoice): DeliveryDraft {
  const kept = memory.get(storeId);
  if (kept) return kept;
  try {
    const raw = JSON.parse(window.sessionStorage.getItem(keyOf(storeId)) ?? 'null');
    if (raw && ['', 'one_price', 'free'].includes(raw.mode) && typeof raw.amount === 'string')
      return { mode: raw.mode, amount: raw.amount };
  } catch {
    // storage blocked or not ours: start from what is saved
  }
  return savedAs(saved);
}

/** `null` = saved, forget it. */
export function keepDeliveryDraft(storeId: string, draft: DeliveryDraft | null): void {
  if (draft) memory.set(storeId, draft);
  else memory.delete(storeId);
  try {
    if (draft) window.sessionStorage.setItem(keyOf(storeId), JSON.stringify(draft));
    else window.sessionStorage.removeItem(keyOf(storeId));
  } catch {
    // storage blocked: the copy in memory still covers Back
  }
}
