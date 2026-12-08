'use client';

import { useEffect, type Dispatch, type SetStateAction } from 'react';
import { api } from '@/lib/api';
import { loadCheckoutInfo, type SavedCheckout } from './savedCheckout';

/**
 * The checkout form of a signed-in shopper starts with the name, phone, e-mail and default address of the account. Everything stays
 * editable and nothing the shopper typed is replaced: the contact part and the address part are each filled only while empty.
 *
 * Nothing of another person shows: the form remembers (this tab only) WHOSE account filled it, and is emptied as soon as the
 * checkout runs for anybody else, also after a session that just ended. A "save my info" copy on the device that names another
 * person gives way to the account.
 */
const CONTACT = ['email', 'firstName', 'lastName', 'phone'] as const;
const ADDRESS = [
  'governorate',
  'area',
  'street',
  'building',
  'floor',
  'apartment',
  'landmark',
] as const;
type Field = (typeof CONTACT)[number] | (typeof ADDRESS)[number];
type PrefillFields = Record<Field, string> & { notes: string; address: string };

interface AccountUser {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  phone?: string | null;
}
interface AccountAddress {
  address1?: string | null;
  governorate?: string | null;
  area?: string | null;
  street?: string | null;
  building?: string | null;
  floor?: string | null;
  apartment?: string | null;
  phone?: string | null;
}

const isEmpty = (form: PrefillFields, fields: readonly Field[]) =>
  fields.every(f => !form[f]?.trim());
const cleared = <T extends PrefillFields>(form: T): T => ({
  ...form,
  ...Object.fromEntries([...CONTACT, ...ADDRESS].map(f => [f, ''])),
  notes: '',
  address: '',
});

const checkoutOwnerKey = (storeId: string) => `force-checkout-owner-${storeId}`;
const same = (a?: string | null, b?: string | null) =>
  (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();

function readOwner(storeId: string): string | null {
  try {
    return window.sessionStorage.getItem(checkoutOwnerKey(storeId));
  } catch {
    return null;
  }
}
/** The stored form of this tab may be shown only to the account that filled it; not before the sign-in is known. */
export function mayShowStoredForm(
  storeId: string,
  userId: string | null,
  authLoading: boolean
): boolean {
  const owner = readOwner(storeId);
  return !owner || (!authLoading && owner === userId);
}
/**
 * The "save my info" copy on this device belongs to somebody else: saved by an account that is not the one signed in now (nobody
 * signed in included: the session may have ended), or a guest's copy that names another person than the signed-in shopper.
 */
export function isOtherPersonsCopy(saved: SavedCheckout, user: AccountUser | null): boolean {
  if (saved.ownerId) return saved.ownerId !== user?.id;
  if (!user) return false;
  return !(saved.email ? same(saved.email, user.email) : same(saved.phone, user.phone));
}
function writeOwner(storeId: string, userId: string | null): void {
  try {
    if (userId) window.sessionStorage.setItem(checkoutOwnerKey(storeId), userId);
    else window.sessionStorage.removeItem(checkoutOwnerKey(storeId));
  } catch {
    // Storage disabled: the form lives in this page only.
  }
}

export function useAccountPrefill<T extends PrefillFields>({
  storeId,
  user,
  authLoading,
  area,
  setForm,
  setSelectedArea,
  setSaveInfo,
}: {
  storeId: string | undefined;
  user: AccountUser | null;
  authLoading: boolean;
  /** The area in the form: the delivery price follows it when the account's address is filled in. */
  area: string;
  setForm: Dispatch<SetStateAction<T>>;
  setSelectedArea: (area: string) => void;
  setSaveInfo: (on: boolean) => void;
}): void {
  const userId = user?.id ?? null;
  useEffect(() => {
    if (!storeId || authLoading) return;
    const owner = readOwner(storeId);
    if (owner && owner !== userId) {
      setForm(cleared);
      setSelectedArea('');
      setSaveInfo(false);
      writeOwner(storeId, null);
      try {
        window.sessionStorage.removeItem(`force-checkout-form-${storeId}`);
      } catch {
        // Non-fatal.
      }
    }
    if (!user || !userId) return;

    const saved = loadCheckoutInfo(storeId);
    if (saved && isOtherPersonsCopy(saved, user)) {
      setForm(prev =>
        [...CONTACT, ...ADDRESS].every(f => same(prev[f], saved[f])) ? cleared(prev) : prev
      );
      setSaveInfo(false);
    }

    writeOwner(storeId, userId);
    setForm(prev =>
      isEmpty(prev, CONTACT)
        ? {
            ...prev,
            email: user.email ?? '',
            firstName: user.firstName ?? '',
            lastName: user.lastName ?? '',
            phone: user.phone ?? '',
          }
        : prev
    );

    let cancelled = false;
    void api
      .get<{ addresses: AccountAddress[] }>('/addresses')
      .then(res => {
        // The API lists the default address first.
        const a = res.success ? res.data?.addresses?.[0] : undefined;
        if (cancelled || !a) return;
        setForm(prev => {
          // Only beside this account's own contact: never an address of the account under somebody else's name.
          if (!isEmpty(prev, ADDRESS) || !same(prev.email, user.email)) return prev;
          return {
            ...prev,
            phone: prev.phone || a.phone || '',
            governorate: a.governorate ?? '',
            area: a.area ?? '',
            street: a.street || a.address1 || '',
            building: a.building ?? '',
            floor: a.floor ?? '',
            apartment: a.apartment ?? '',
          };
        });
      })
      .catch(() => {
        // No address: the shopper types it, as a guest does.
      });
    return () => {
      cancelled = true;
    };
    // `user` is read for the id in the list; a refreshed copy of the same account must not fill the form again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeId, userId, authLoading]);

  useEffect(() => {
    if (area) setSelectedArea(area);
  }, [area, setSelectedArea]);

  // The Back button can bring this page back as it was left, with the account's details on it, after a sign-out on a later page.
  // Load it again: the sign-in is asked anew, and the form of this tab returns only for its owner.
  useEffect(() => {
    if (!userId) return;
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) window.location.reload();
    };
    window.addEventListener('pageshow', onShow);
    return () => window.removeEventListener('pageshow', onShow);
  }, [userId]);
}
