import { API_URL } from './api';
import { fetchWithDeadline, OPTIONAL_READ_DEADLINE_MS } from './fetch-deadline';

/** What the PDP trust line needs to say "cash on delivery": the merchant's own names. */
export interface CodOffer {
  name: string | null;
  nameAr: string | null;
}

/**
 * Server-side: does this store offer cash on delivery right now? Read from the
 * store's own `/payments/config` (the checkout's source) while the PDP renders,
 * so the trust line is in the server HTML and never inserted after load (W1c
 * review I5: the client fetch shifted the layout under the buy button).
 *
 * Freshness (Ruling RESOLVE-SWR-2): from the data cache, purged by every payment-settings write
 * (`PaymentService.clearCache` -> `layout:<storeId>`). It used to be read on every render, so each first visitor of
 * a product page waited for it, while the stored page around it was never purged by such a write. The store is part
 * of the cache key through the `X-Store-ID` header. The checkout keeps its own live read.
 * Never throws: unknown = `null` = no COD claim.
 */
export async function fetchCodOffer(store: {
  id: string;
  domain?: string | null;
}): Promise<CodOffer | null> {
  if (!store.id || store.id === 'demo') return null;
  try {
    // An extra: no COD badge when it is slow (the price and checkout never depend on it).
    const res = await fetchWithDeadline(`${API_URL}/payments/config`, {
      deadlineMs: OPTIONAL_READ_DEADLINE_MS,
      next: { revalidate: 60, tags: [`layout:${store.id}`] },
      headers: {
        'Content-Type': 'application/json',
        'X-Store-ID': store.id,
        ...(store.domain ? { 'x-store-domain': store.domain } : {}),
      },
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      success?: boolean;
      data?: { cod?: { displayName?: unknown; displayNameAr?: unknown } | null };
    };
    const cod = json?.success ? json.data?.cod : null;
    if (!cod || typeof cod !== 'object') return null;
    const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
    return { name: str(cod.displayName), nameAr: str(cod.displayNameAr) };
  } catch {
    return null;
  }
}
