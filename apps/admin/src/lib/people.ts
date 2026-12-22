import { isErasedName, isErasedPerson, type NamedPerson } from '@ebda/shared';
import { useT } from '@/i18n/useT';

export { gatewayTransactionId, shownEmail } from '@ebda/shared';

/** The name to show for a person: an erased one gets the screen's own words for it. */
export function customerFullName(person: NamedPerson, erasedLabel: string): string {
  if (isErasedPerson(person)) return erasedLabel;
  return `${person?.firstName ?? ''} ${person?.lastName ?? ''}`.trim();
}

/** The two letters in a person's circle; none for an erased one, whose stored words would read "DU". */
export function initials(person: NamedPerson): string {
  if (isErasedPerson(person)) return '';
  return `${person?.firstName?.[0] ?? ''}${person?.lastName?.[0] ?? ''}`;
}

/** For a shop's customer (DELETED-CUSTOMER-ONE-WORD-1222); a staff account reads `common.deletedAccount`. */
export function useCustomerName(): (person: NamedPerson) => string {
  const t = useT('common');
  return person => customerFullName(person, t('deletedCustomer'));
}

/** For a merchant or staff account. */
export function useAccountName(): (person: NamedPerson) => string {
  const t = useT('common');
  return person => customerFullName(person, t('deletedAccount'));
}

/** The same for a customer name the API sends already joined. */
export function useStoredCustomerName(): (name: string) => string {
  const t = useT('common');
  return name => (isErasedName(name) ? t('deletedCustomer') : name);
}
