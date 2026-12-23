'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useAuth } from '../contexts/AuthContext';
import { useFeatures } from '../contexts/FeatureContext';
import { useStore } from '../contexts/StoreContext';

export interface WalletSummary {
  balance: number;
  /** The store lets this customer spend the balance at checkout. */
  checkoutAvailable: boolean;
}

/**
 * Customer wallet (store credit, D1) summary for the signed-in shopper.
 *
 * `wallet` is `null` unless the API itself confirms the wallet. `enabledFeatures`
 * alone is not trusted: it rides the edge-cached store payload, so right after a
 * deploy (or a super-admin toggle) it can still say "on" for a store whose wallet
 * the API has already switched off. Only a 200 from the wallet endpoint shows a
 * balance. `errorCode` is set when the read failed rather than answered "no
 * wallet": the account menu then keeps its Wallet link and the page offers a retry.
 *
 * A short cache stops the account layout, the wallet page and checkout from
 * each re-fetching within one visit. It is keyed on the store AND the signed-in
 * customer: keyed on the store alone, a second shopper signing in on the same
 * browser within the window (a shared device, or logout → login without a
 * reload) would be shown the previous shopper's balance.
 */
const CACHE_MS = 15_000;
/** The wallet is off for the store, or this sign-in is not a customer of it (wallet.routes.ts). */
const NO_WALLET = new Set(['FEATURE_DISABLED', 'FORBIDDEN', 'CUSTOMER_NOT_FOUND']);

interface Summary {
  wallet: WalletSummary | null;
  /** The code of a read that could not be answered; null when the API said yes or no. */
  errorCode: string | null;
}

const cache = new Map<string, { at: number; value: Promise<Summary> }>();

function fetchSummary(storeId: string, customerId: string, force = false): Promise<Summary> {
  const key = `${storeId}:${customerId}`;
  const hit = cache.get(key);
  if (!force && hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const value: Promise<Summary> = api
    .getWallet(storeId)
    .then(res => {
      if (res.success && res.data) {
        const { balance, checkoutAvailable } = res.data;
        return { wallet: { balance, checkoutAvailable }, errorCode: null };
      }
      // Only the API's own "no wallet here" answers are a no; anything else is a read that failed.
      const code = res.error?.code ?? 'UNKNOWN';
      return { wallet: null, errorCode: NO_WALLET.has(code) ? null : code };
    })
    .catch(() => ({ wallet: null, errorCode: 'NETWORK_ERROR' }));
  cache.set(key, { at: Date.now(), value });
  return value;
}

export function useWallet(): {
  wallet: WalletSummary | null;
  isLoading: boolean;
  errorCode: string | null;
  refresh: () => void;
} {
  const { isAuthenticated, user } = useAuth();
  const { isEnabled } = useFeatures();
  const { store } = useStore();
  const storeId = store?.id;
  const customerId = user?.id;
  const eligible =
    isAuthenticated &&
    !!customerId &&
    !!storeId &&
    storeId !== 'demo' &&
    isEnabled('customer_wallet');

  const [wallet, setWallet] = useState<WalletSummary | null>(null);
  const [isLoading, setIsLoading] = useState(eligible);
  const [nonce, setNonce] = useState(0);
  const [errorCode, setErrorCode] = useState<string | null>(null);

  useEffect(() => {
    if (!eligible || !storeId || !customerId) {
      setWallet(null);
      setErrorCode(null);
      setIsLoading(false);
      return;
    }
    let cancelled = false;
    setIsLoading(true);
    fetchSummary(storeId, customerId, nonce > 0).then(value => {
      if (cancelled) return;
      setWallet(value.wallet);
      setErrorCode(value.errorCode);
      setIsLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [eligible, storeId, customerId, nonce]);

  const refresh = useCallback(() => setNonce(n => n + 1), []);

  return { wallet, isLoading, errorCode, refresh };
}
