/**
 * The shop's return forms send a reason as a code (`defective`); a merchant's own return is free text. A code the
 * messages know is shown in the page's language, anything else exactly as it was written (row 4150).
 */
export function returnReason(
  t: { (key: string): string; has(key: string): boolean },
  reason: string | null | undefined
) {
  // a return can carry no reason: `test(undefined)` would read it as the word "undefined"
  return reason && /^[a-z_]+$/.test(reason) && t.has(reason) ? t(reason) : reason;
}
