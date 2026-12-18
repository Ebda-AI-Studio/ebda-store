import { API_URL } from './api';
import { fetchWithDeadline, OPTIONAL_READ_DEADLINE_MS } from './fetch-deadline';

/** Methods that let the shopper pay in instalments: Paymob valU, Kashier bnpl. (Paymob `kiosk` is one payment at an outlet.) */
const INSTALMENT_METHODS = new Set(['valu', 'bnpl']);

/** Instalments can be chosen at this shop's checkout; `gold`: for a gold piece too (Ruling SHARIA-GOLD-1). */
export interface InstalmentOffer {
  gold: boolean;
}

/**
 * Server-side: can a shopper really pay in instalments here (audit row 10)? The estimate on the product page is the merchant's own
 * arithmetic (Ruling B2-9); without a method that offers instalments it names a way to pay the checkout does not have. Read only for
 * a shop that switched the estimate on, from the checkout's own source, with the request of `fetchCodOffer` so both share one
 * answer. Never throws: unknown = null = no line.
 */
export async function fetchInstalmentOffer(store: {
  id: string;
  domain?: string | null;
  settings?: unknown;
}): Promise<InstalmentOffer | null> {
  const setting = (store.settings as { instalments?: { enabled?: unknown } | null } | null)
    ?.instalments;
  if (!store.id || store.id === 'demo' || setting?.enabled !== true) return null;
  try {
    // An extra: no instalment estimate when it is slow (an estimate only, checkout prices from the server).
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
    const { data } = (await res.json()) as {
      data?: { methods?: Record<string, Array<{ code?: string }>>; goldPrepaidOnly?: boolean };
    };
    const offered = Object.values(data?.methods ?? {})
      .flat()
      .some(m => INSTALMENT_METHODS.has(String(m?.code)));
    return offered ? { gold: data?.goldPrepaidOnly === false } : null;
  } catch {
    return null;
  }
}
