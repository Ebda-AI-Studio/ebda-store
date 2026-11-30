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
import { API_URL } from './api';

export const AFFILIATE_COOKIE = 'affiliate_ref';
// pq-allow(unused-export): pinned against the cookie notice in tests/unit/legal-followups-1130.test.tsx
export const AFFILIATE_COOKIE_DAYS = 30;

/** A code seen before consent. Memory only: it dies with the page. */
let pendingRef: string | null = null;

/** Test hook: forget the in-memory code. */
// pq-allow(unused-export): test seam, imported by tests/unit/affiliate-consent.test.tsx
export function __resetPendingAffiliateRef(): void {
  pendingRef = null;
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
      if (urlRef) pendingRef = urlRef;
      return;
    }
    const ref = urlRef ?? pendingRef;
    if (!ref) return;
    if (hasCookie()) {
      pendingRef = null;
      return; // already tracked: keep the first code for its 30 days
    }
    writeAffiliateCookie(ref);
    pendingRef = null;
    // Register the click server-side (fire-and-forget); tracking must never break the page.
    fetch(`${API_URL}/public/${storeId}/affiliates/track?ref=${encodeURIComponent(ref)}`, {
      method: 'GET',
    }).catch(() => {});
  }, [storeId, urlRef, marketing, decided]);
}
