'use client';

import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { useAuth } from '@/lib/auth';
import { apiGet } from '@/lib/api';

interface Store {
  id: string;
  name: string;
  timezone?: string;
}

interface StoreContextType {
  stores: Store[];
  selectedStoreId: string;
  setSelectedStoreId: (id: string) => void;
  selectedStore: Store | undefined;
  isLoading: boolean;
  /** Set when the shop list could not be read: `stores` is then unknown, not empty. */
  loadError?: string | null;
  reload?: () => void;
}

const StoreContext = createContext<StoreContextType | null>(null);

const STORAGE_KEY = 'selectedStoreId';

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const { isAuthenticated } = useAuth();
  const [stores, setStores] = useState<Store[]>([]);
  const [selectedStoreId, setSelectedStoreIdState] = useState<string>('all');
  const [isLoading, setIsLoading] = useState(true);

  const setSelectedStoreId = useCallback((id: string) => {
    setSelectedStoreIdState(id);
    try {
      localStorage.setItem(STORAGE_KEY, id);
    } catch {
      // localStorage may be unavailable
    }
  }, []);

  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadKey, setLoadKey] = useState(0);
  const reload = useCallback(() => {
    setIsLoading(true);
    setLoadKey(k => k + 1);
  }, []);

  useEffect(() => {
    if (!isAuthenticated) return;

    async function fetchStores() {
      try {
        const { data, error } = await apiGet<{ stores?: Store[] } | Store[]>(
          '/api/v1/admin/stores'
        );
        // an answer with no readable body has no error either; '' shows the standard sentence
        setLoadError(data ? null : (error?.message ?? ''));
        if (data) {
          const raw = (data as { stores?: Store[] }).stores || data;
          const storeList: Store[] = Array.isArray(raw) ? raw : [];
          setStores(storeList);

          // Restore from localStorage or pick default
          let persisted: string | null = null;
          try {
            persisted = localStorage.getItem(STORAGE_KEY);
          } catch {
            // ignore
          }

          if (persisted && (persisted === 'all' || storeList.some(s => s.id === persisted))) {
            setSelectedStoreIdState(persisted);
          } else if (storeList.length === 1) {
            setSelectedStoreIdState(storeList[0].id);
          } else {
            setSelectedStoreIdState('all');
          }
        }
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : String(err));
      } finally {
        setIsLoading(false);
      }
    }

    fetchStores();
  }, [isAuthenticated, loadKey]);

  const selectedStore = stores.find(s => s.id === selectedStoreId);

  return (
    <StoreContext.Provider
      value={{
        stores,
        selectedStoreId,
        setSelectedStoreId,
        selectedStore,
        isLoading,
        loadError,
        reload,
      }}
    >
      {children}
    </StoreContext.Provider>
  );
}

const defaultStoreContext: StoreContextType = {
  stores: [],
  selectedStoreId: 'all',
  setSelectedStoreId: () => {},
  selectedStore: undefined,
  isLoading: true,
};

export function useStore() {
  const context = useContext(StoreContext);
  return context ?? defaultStoreContext;
}
