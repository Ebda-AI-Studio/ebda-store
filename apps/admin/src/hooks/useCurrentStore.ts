'use client';

import { useEffect, useState, useCallback } from 'react';
import { apiGet } from '@/lib/api';
import { ATTENTION_REFRESH_EVENT } from '@/lib/store-written';

/**
 * Superset of the store fields any admin page has been observed reading
 * from the per-page `apiGet('/api/v1/stores/:id')` calls this hook
 * replaces. Every consumer that previously defined its own inline
 * `Store` or `StoreResponse` interface should pull from here instead.
 */
export interface Store {
  id: string;
  name: string;
  nameAr?: string;
  slug: string;
  // The VERIFIED custom domain (the only one served). An unverified claim is in
  // `pendingDomain` until the provider verifies it; released after 72h.
  domain?: string;
  pendingDomain?: string | null;
  domainStatus?: 'pending' | 'active' | 'failed' | null;
  domainClaimedAt?: string | null;
  // Legacy frontend-hosting-provider column. Cloudflare-for-SaaS is the only
  // provider now (Vercel cancelled 2026-07); no UI reads/writes this anymore.
  domainProvider?: string | null;
  logo?: string;
  logoAr?: string;
  favicon?: string;
  description?: string;
  descriptionAr?: string;
  currency: string;
  timezone: string;
  template: string;
  theme?: Record<string, unknown>;
  socialLinks?: Record<string, unknown>;
  email?: string;
  phone?: string;
  phoneAr?: string;
  whatsapp?: string;
  address?: string;
  addressAr?: string;
  settings?: Record<string, unknown> | null;
  enabledFeatures?: string[];
  // Hero
  heroTitle?: string | null;
  heroTitleAr?: string | null;
  heroSubtitle?: string | null;
  heroSubtitleAr?: string | null;
  heroCtaText?: string | null;
  heroCtaTextAr?: string | null;
  heroCtaLink?: string | null;
  heroImage?: string | null;
  // SEO — email sender local-part (the prefix before @ on outbound mail).
  // Configured on the /seo page; the /domain DNS preview reads it so the
  // shown sender matches the address real mail is sent from.
  emailSenderLocalPart?: string | null;
  // Marketing pixels — stored as a JSON blob on the store record
  marketingPixels?: Record<string, unknown>;
  // Dashboard/admin fields — present on GET /stores/:id responses, used by
  // the super-admin store detail screen. Optional because narrow consumers
  // (hero, domain, branding, etc.) don't depend on them.
  status?: string;
  plan?: string;
  createdAt?: string;
  updatedAt?: string;
  owner?: {
    id: string;
    email: string;
    firstName: string;
    lastName: string;
  };
  _count?: {
    products: number;
    orders: number;
    customers: number;
  };
  stats?: {
    revenue: number;
    ordersThisMonth: number;
  };
}

// Module-scope caches dedupe concurrent calls and avoid re-fetching on
// route transitions within the same admin session. Each entry has a
// 5-minute TTL so the dashboard counts (orders, products) don't go stale
// for the entire browser session after new orders/products come in.
// Using in-memory TTL (not Redis) so there is no sub-120s Redis-TTL
// penalty — this cache never touches Neon directly.
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const cache = new Map<string, { store: Store; expiresAt: number }>();
const inFlight = new Map<string, Promise<Store>>();

// A save anywhere in the admin drops the cached shop: the next page reads what was just saved.
// The count lets a read that started before the save know its answer is old, so it is not kept.
let saves = 0;
if (typeof window !== 'undefined') {
  window.addEventListener(ATTENTION_REFRESH_EVENT, () => {
    saves++;
    cache.clear();
    inFlight.clear();
  });
}

function cacheGet(storeId: string): Store | undefined {
  const entry = cache.get(storeId);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    cache.delete(storeId);
    return undefined;
  }
  return entry.store;
}

function cacheSet(storeId: string, store: Store): void {
  cache.set(storeId, { store, expiresAt: Date.now() + CACHE_TTL_MS });
}

/**
 * Why a store read failed, so a page can tell "no such store" (404) from "you may not open this" (403, e.g. staff on an
 * owner-only read) and from an outage. Before this every failure read as "Store not found".
 */
export class StoreFetchError extends Error {
  readonly status?: number;
  readonly code?: string;
  constructor(message: string, status?: number, code?: string) {
    super(message);
    this.name = 'StoreFetchError';
    this.status = status;
    this.code = code;
  }
}

/** A refused read (403): permission, not a missing store. */
export function isForbiddenError(error: unknown): boolean {
  return error instanceof StoreFetchError && error.status === 403;
}

async function fetchStore(storeId: string): Promise<Store> {
  const existing = inFlight.get(storeId);
  if (existing) return existing;

  const savesAtStart = saves;
  const promise = apiGet<{ store: Store }>(`/api/v1/stores/${storeId}`).then(res => {
    if (res.error) {
      throw new StoreFetchError(
        res.error.status === 404 ? 'Store not found' : res.error.message,
        res.error.status,
        res.error.code
      );
    }
    if (!res.data?.store) throw new StoreFetchError('Store not found', 404);
    if (saves === savesAtStart) cacheSet(storeId, res.data.store);
    return res.data.store;
  });
  inFlight.set(storeId, promise);
  // Clear the in-flight marker once settled, success or not, so a later refetch() can fire a new request.
  // Only its own marker: after a save a newer read may already hold the place.
  const clear = () => {
    if (inFlight.get(storeId) === promise) inFlight.delete(storeId);
  };
  promise.then(clear, clear);
  return promise;
}

/**
 * Fetch a single store by id with in-memory dedupe + cache. Replaces the
 * ad-hoc `useState<Store | null>` + `useEffect(() => apiGet(...))` blocks
 * that had been duplicated across ~8 admin pages.
 *
 * - Concurrent calls for the same storeId share one network request.
 * - Subsequent mounts read from the cache (zero network, synchronous).
 * - Call `refetch()` to invalidate the cache entry and re-fetch.
 *
 * Not used for per-section mutations (branding, theme, contact, etc.) —
 * those still hit their dedicated endpoints. This is the *read* side.
 */
export function useCurrentStore(storeId: string | null | undefined) {
  const [store, setStore] = useState<Store | null>(() =>
    storeId ? (cacheGet(storeId) ?? null) : null
  );
  const [isLoading, setIsLoading] = useState<boolean>(() => (storeId ? !cacheGet(storeId) : false));
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    if (!storeId) {
      setStore(null);
      setIsLoading(false);
      return;
    }

    const cached = cacheGet(storeId);
    if (cached) {
      setStore(cached);
      setIsLoading(false);
      return;
    }

    let cancelled = false;
    setIsLoading(true);
    fetchStore(storeId)
      .then(s => {
        if (!cancelled) setStore(s);
      })
      .catch(err => {
        if (!cancelled) setError(err instanceof Error ? err : new Error(String(err)));
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [storeId]);

  const refetch = useCallback(async () => {
    if (!storeId) return;
    cache.delete(storeId);
    inFlight.delete(storeId);
    setIsLoading(true);
    setError(null);
    try {
      setStore(await fetchStore(storeId));
    } catch (err) {
      setError(err instanceof Error ? err : new Error(String(err)));
    } finally {
      setIsLoading(false);
    }
  }, [storeId]);

  return { store, isLoading, error, refetch };
}
