'use client';

/**
 * Affiliate referral capture (Ruling CONSENT-AFFILIATE-1, Ahmad 2026-11-30: "only after Accept").
 *
 * `?ref=CODE` is an advertising-style identifier, so it is stored (cookie `affiliate_ref`, 30 days) and reported
 * (GET .../affiliates/track) ONLY while the shopper's cookie choice is Accept (marketing === true). No choice yet or
 * Reject = nothing written and nothing sent; the affiliate loses the credit. A code seen before the shopper accepts is
 * held in this module's MEMORY only (never cookie / localStorage / sessionStorage) and written when Accept arrives, in
 * the same visit. Withdrawing consent (decided + marketing off) removes the cookie.
 *
 * One hook, used by the layout's AffiliateTracker and by the affiliate signup page (they used to hold two copies).
 */
import { useEffect } from 'react';
import { useSearchParams } from 'next/navigation';
import { useStore } from '../contexts/StoreContext';
import { useConsent } from '../contexts/ConsentContext';
import { readMarketingConsentFromCookie } from './consent-cookie';
import { API_URL, api } from './api';

const AFFILIATE_COOKIE = 'affiliate_ref';
// pq-allow(unused-export): pinned against the cookie notice in tests/unit/legal-followups-1130.test.tsx
export const AFFILIATE_COOKIE_DAYS = 30;

/** A code seen before consent, with the store it was seen on. Memory only: it dies with the page. */
let pendingRef: string | null = null;
let pendingStoreId: string | null = null;

/** Test hook: forget the in-memory code. */
// pq-allow(unused-export): test seam, imported by tests/unit/affiliate-consent.test.tsx
export function __resetPendingAffiliateRef(): void {
  pendingRef = null;
  pendingStoreId = null;
}

function register(storeId: string, ref: string): void {
  let visitor: string;
  try {
    visitor = api.getSessionId();
  } catch {
    return; // no browser storage: no cart and no order either, so there is nothing this click could be linked to
  }
  // keepalive: the first Accept reloads the page right after, and a plain fetch would be cancelled by the reload.
  fetch(`${API_URL}/public/${storeId}/affiliates/track?ref=${encodeURIComponent(ref)}`, {
    method: 'GET',
    keepalive: true,
    // the same visitor id the order is sent with: the server links an order only to a click of its own visitor
    headers: { 'X-Session-ID': visitor },
  }).catch(() => {});
}

/**
 * Called by ConsentContext.setConsent when the shopper presses Accept, BEFORE its page reload: the in-memory code would
 * not survive the reload, so a code seen earlier in the visit (an in-app navigation since ?ref) is written now. Only ever
 * called on Accept; nothing was stored before.
 */
export function flushPendingAffiliateRef(): void {
  if (typeof document === 'undefined' || !pendingRef || !pendingStoreId) return;
  const ref = pendingRef;
  const storeId = pendingStoreId;
  pendingRef = null;
  pendingStoreId = null;
  if (hasCookie()) return;
  writeAffiliateCookie(ref);
  register(storeId, ref);
}

function hasCookie(): boolean {
  return document.cookie
    .split(';')
    .map(c => c.trim())
    .some(c => c.startsWith(`${AFFILIATE_COOKIE}=`));
}

function secureAttr(): string {
  return window.location.protocol === 'https:' ? '; Secure' : ''; // ZAP 10011
}

function writeAffiliateCookie(ref: string): void {
  const expires = new Date();
  expires.setDate(expires.getDate() + AFFILIATE_COOKIE_DAYS);
  document.cookie = `${AFFILIATE_COOKIE}=${encodeURIComponent(ref)}; expires=${expires.toUTCString()}; path=/; SameSite=Lax${secureAttr()}`;
}

function clearAffiliateCookie(): void {
  document.cookie = `${AFFILIATE_COOKIE}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/; SameSite=Lax${secureAttr()}`;
}

/**
 * The code to send with the order (`affiliateRef` on POST /public/orders): the affiliate cookie, and only while the shopper's
 * recorded choice is Accept. Read at submit time from the consent cookie itself, not from the cookie's presence: a cookie written
 * by an older build survives while the shopper is undecided or has rejected. Never touches memory-held codes (those become the
 * cookie at Accept) and never throws. The server re-checks the code against this store, so this is a courtesy, not the gate.
 */
export function consentedAffiliateRef(): string | undefined {
  try {
    if (typeof document === 'undefined' || !readMarketingConsentFromCookie()) return undefined;
    const hit = document.cookie
      .split(';')
      .map(c => c.trim())
      .find(c => c.startsWith(`${AFFILIATE_COOKIE}=`));
    const raw = hit ? decodeURIComponent(hit.slice(AFFILIATE_COOKIE.length + 1)) : '';
    return raw && raw.length <= 64 ? raw : undefined;
  } catch {
    return undefined;
  }
}

export function useAffiliateReferral(): void {
  const { store } = useStore();
  const searchParams = useSearchParams();
  const { consent } = useConsent();
  const decided = consent !== null;
  const marketing = consent?.marketing === true;
  const storeId = store?.id;
  const urlRef = searchParams?.get('ref') ?? null;

  useEffect(() => {
    if (!storeId || storeId === 'demo') return;
    if (!marketing) {
      // Withdrawn or rejected: the cookie goes. A code in the URL is held in memory for a later Accept.
      if (decided && hasCookie()) clearAffiliateCookie();
      if (urlRef) {
        pendingRef = urlRef;
        pendingStoreId = storeId;
      }
      return;
    }
    const ref = urlRef ?? pendingRef;
    if (!ref) return;
    if (hasCookie()) {
      pendingRef = null;
      pendingStoreId = null;
      return; // already tracked: keep the first code for its 30 days
    }
    writeAffiliateCookie(ref);
    pendingRef = null;
    pendingStoreId = null;
    register(storeId, ref); // fire-and-forget; tracking must never break the page
  }, [storeId, urlRef, marketing, decided]);
}
