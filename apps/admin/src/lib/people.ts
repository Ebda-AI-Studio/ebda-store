import { useT } from '@/i18n/useT';

type Person = { firstName?: string | null; lastName?: string | null } | null | undefined;

/**
 * An erased account is stored as "Deleted User" (packages/repo/src/do/customer-auth.ts). The stored name is data, so the
 * screen says it in its own language.
 */
export function customerFullName(person: Person, deletedLabel: string): string {
  if (person?.firstName === 'Deleted' && person.lastName === 'User') return deletedLabel;
  return `${person?.firstName ?? ''} ${person?.lastName ?? ''}`.trim();
}

export function useCustomerName(): (person: Person) => string {
  const t = useT('common');
  return person => customerFullName(person, t('deletedAccount'));
}

/** A payment provider's transaction number. InstaPay has none: what is stored there is our own idempotency key. */
export function gatewayTransactionId(id: string | null | undefined): string | null {
  return id && !id.startsWith('instapay_') ? id : null;
}
