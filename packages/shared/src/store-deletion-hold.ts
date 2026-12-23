/**
 * LEGAL-STOP-1223: no shop deletion runs, an owner's due request or a super admin's, until the deletion keeps what the law asks
 * to be kept. A constant in code on purpose: no variable or setting can lift it by accident. The API and the admin app both
 * read it, so no mail or screen gives a deletion date while it is on, and the old words come back when it is lifted.
 *
 * BEFORE LIFTING IT, decide what happens to the deletions that carry no `heldAt` mark: a request made before the hold whose date
 * has not passed (its sleeping job would run it on time) and a half-finished erasure (its marker has no mark).
 */
export function storeDeletionHeld(): boolean {
  return true;
}

/** The one sentence every refusal adds while the hold is on. */
export const STORE_DELETION_HOLD_NOTE = {
  en: 'The deletion is on hold. Contact Ebda Store support.',
  ar: 'المسح متوقف دلوقتي. كلّم دعم «ابدأ ستور».',
} as const;
