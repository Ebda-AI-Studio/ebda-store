import { useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useToast } from '@ebda/ui';
import { useT } from '@/i18n/useT';

/**
 * Says why a super admin's suspend / activate was refused. A missing delivery price (DELIVERY-PRICE-BEFORE-OPEN-1) also gets
 * the way to the prices, and stays long enough to be used.
 */
export function useStatusRefusedToast(storeId: string) {
  const { addToast } = useToast();
  const router = useRouter();
  const t = useT('stores.dashboard.quickActions');
  return useCallback(
    (title: string, error: { code?: string; message: string }) =>
      addToast({
        type: 'error',
        title,
        message: error.message,
        duration: 8000,
        ...(error.code === 'DELIVERY_PRICE_REQUIRED'
          ? {
              duration: 15_000,
              action: {
                label: t('openDelivery'),
                onClick: () => router.push(`/stores/${storeId}/shipping`),
              },
            }
          : {}),
      }),
    [addToast, router, t, storeId]
  );
}
