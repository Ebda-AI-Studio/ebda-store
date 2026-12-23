/**
 * Internal words that must not reach a screen. Shared by the admin, the orders app and the storefront.
 */
export type NamedPerson =
  | { firstName?: string | null; lastName?: string | null }
  | null
  | undefined;

/**
 * A closed account is stored as "Deleted User" (packages/repo/src/do/customer-auth.ts), an erased shopper as "Erased User"
 * (erase-shopper.ts). The stored name is data, so each screen says it in its own language.
 */
export function isErasedPerson(person: NamedPerson): boolean {
  return (
    person?.lastName === 'User' && (person.firstName === 'Deleted' || person.firstName === 'Erased')
  );
}

/** The same for a name that arrives already joined (search results, reports). */
export function isErasedName(name: string | null | undefined): boolean {
  return name === 'Deleted User' || name === 'Erased User';
}

/** Both erasures store `erased-<id>@anonymized.local`: a placeholder, not an address anyone can read or write to. */
export function shownEmail(email: string | null | undefined): string {
  return email && !email.endsWith('@anonymized.local') ? email : '';
}

/**
 * A payment provider's transaction number. InstaPay and cash on delivery have none: what is stored for them is our own
 * idempotency key.
 */
export function gatewayTransactionId(id: string | null | undefined): string | null {
  return id && !/^(instapay|cod)_/.test(id) ? id : null;
}
