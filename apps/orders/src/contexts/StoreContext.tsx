'use client';

import { Fragment, createContext, useCallback, useContext, useEffect, useState } from 'react';
import { resolveStoreTimeZone } from '@ebda/shared';
import { useAuth } from '@/lib/auth';
import { apiGet } from '@/lib/api';
import { setStoreTimeZone } from '@/lib/store-time';

export interface Store {
  id: string;
  name: string;
  timezone?: string;
}

interface StoreContextType {
  stores: Store[];
  selectedStoreId: string | null;
  setSelectedStoreId: (id: string) => void;
  selectedStore: Store | undefined;
  isLoading: boolean;
  /** The shop list could not be read: not the same as an account with no shops. */
  loadFailed: boolean;
  reload: () => void;
}

const StoreContext = createContext<StoreContextType | null>(null);

const STORAGE_KEY = 'force-orders-selectedStoreId';
const NO_STORES: Store[] = [];

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  // This provider outlives a sign-in, so everything it holds carries the account it was loaded for and is shown to nobody else.
  const [loaded, setLoaded] = useState<{
    userId: string;
    stores: Store[];
    selectedStoreId: string | null;
    failed: boolean;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const own = loaded && loaded.userId === userId ? loaded : null;

  const setSelectedStoreId = useCallback((id: string) => {
    setLoaded(now => now && { ...now, selectedStoreId: id });
    try {
      localStorage.setItem(STORAGE_KEY, id);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (!userId) return;
    const owner = userId;
    let cancelled = false;

    async function fetchStores() {
      let storeList: Store[] = [];
      let selected: string | null = null;
      let failed = false;
      try {
        const { data, error } = await apiGet<{ stores?: Store[] } | Store[]>(
          '/api/v1/admin/stores'
        );
        if (cancelled) return;
        if (error) failed = true;
        const raw = (data as { stores?: Store[] })?.stores ?? data;
        storeList = Array.isArray(raw) ? raw : [];

        let persisted: string | null = null;
        try {
          persisted = localStorage.getItem(STORAGE_KEY);
        } catch {
          // ignore
        }

        if (persisted && storeList.some(s => s.id === persisted)) {
          selected = persisted;
        } else if (storeList.length > 0) {
          // Default to the first store (single-store merchants auto-select).
          selected = storeList[0].id;
        }
      } catch {
        failed = true;
      } finally {
        if (!cancelled)
          setLoaded({ userId: owner, stores: storeList, selectedStoreId: selected, failed });
      }
    }

    fetchStores();
    return () => {
      cancelled = true;
    };
  }, [userId, attempt]);

  const reload = useCallback(() => {
    setLoaded(null);
    setAttempt(n => n + 1);
  }, []);

  const stores = own?.stores ?? NO_STORES;
  const selectedStoreId = own?.selectedStoreId ?? null;
  const isLoading = own === null;
  const selectedStore = stores.find(s => s.id === selectedStoreId);
  const zone = resolveStoreTimeZone(selectedStore?.timezone);
  // Set before the pages below render; keyed on it, so a store in another zone re-reads "today".
  setStoreTimeZone(zone);

  return (
    <StoreContext.Provider
      value={{
        stores,
        selectedStoreId,
        setSelectedStoreId,
        selectedStore,
        isLoading,
        loadFailed: own?.failed ?? false,
        reload,
      }}
    >
      <Fragment key={zone}>{children}</Fragment>
    </StoreContext.Provider>
  );
}

export function useStore() {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error('useStore must be used within a StoreProvider');
  return ctx;
}
