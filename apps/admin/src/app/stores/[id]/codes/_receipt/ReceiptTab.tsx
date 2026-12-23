'use client';

import { useEffect, useState } from 'react';
import { useT } from '@/i18n/useT';
import { apiGet } from '../../../../../lib/api';
import { ReceiptBarcodePicker } from '../../../../../components/ReceiptBarcodePicker';
import { ErrorState } from '../../../../../components/ErrorState';

/** The order barcode on receipts, packing slips and invoices (moved here from the delivery page). */
export function ReceiptTab({ storeId }: { storeId: string }) {
  const t = useT('codes.receipt');
  const [state, setState] = useState<{ loaded: boolean; shape: string | undefined }>({
    loaded: false,
    shape: undefined,
  });

  // A failed read: the picker would choose "plain", and Save would write it over the shop's own shape.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoadError(null);
    apiGet<{ store: { settings?: { receiptBarcodeShape?: string } } }>(
      `/api/v1/stores/${storeId}`
    ).then(({ data, error }) => {
      if (!alive) return;
      if (error) setLoadError(error.message);
      else setState({ loaded: true, shape: data?.store?.settings?.receiptBarcodeShape });
    });
    return () => {
      alive = false;
    };
  }, [storeId, attempt]);

  if (loadError !== null)
    return <ErrorState message={loadError} onRetry={() => setAttempt(n => n + 1)} />;
  if (!state.loaded)
    return (
      <div className="flex h-40 items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-b-2 border-primary" />
      </div>
    );
  return (
    <div className="page-reading space-y-4">
      <p className="text-sm text-muted-foreground">{t('intro')}</p>
      <ReceiptBarcodePicker
        storeId={storeId}
        value={state.shape}
        onSaved={shape => setState({ loaded: true, shape })}
        selfCheck
      />
    </div>
  );
}
