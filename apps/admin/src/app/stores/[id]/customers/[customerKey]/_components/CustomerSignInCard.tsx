'use client';

import { useState } from 'react';
import { Modal } from '@ebda/ui';
import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/useT';
import { apiPut } from '@/lib/api';

interface CustomerSignInCardProps {
  storeId: string;
  customerId: string;
  /** A live account's status. `inactive` (not set by this card) is not offered back here. */
  status: 'active' | 'suspended';
  onChanged: (status: 'active' | 'suspended') => void;
}

/**
 * Block or unblock a registered customer's sign-in (`PUT …/customers/:customerId/status`, owner only). A block ends their
 * sessions at once; it does not stop guest orders, and the confirm step says so.
 */
export function CustomerSignInCard({
  storeId,
  customerId,
  status,
  onChanged,
}: CustomerSignInCardProps) {
  const t = useT('customers.detail.signIn');
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const blocked = status === 'suspended';

  const save = async (next: 'active' | 'suspended') => {
    setSaving(true);
    setError(null);
    try {
      const res = await apiPut(`/api/v1/stores/${storeId}/customers/${customerId}/status`, {
        status: next,
      });
      if (res.error)
        setError(t('failed')); // the API's text is English: never in the Arabic admin
      else onChanged(next);
    } catch {
      setError(t('failed'));
    } finally {
      setSaving(false);
      setAsking(false);
    }
  };

  return (
    <div className="rounded-md border bg-card p-6 shadow-sm">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex-1">
          <h2 className="font-semibold text-foreground">{t('title')}</h2>
          <p
            className={
              blocked ? 'text-sm font-medium text-destructive-ink' : 'text-sm text-muted-foreground'
            }
          >
            {blocked ? t('blocked') : t('open')}
          </p>
        </div>
        <Button
          variant="outline"
          onClick={() => (blocked ? save('active') : setAsking(true))}
          isLoading={saving}
          disabled={saving}
        >
          {blocked ? t('unblock') : t('block')}
        </Button>
      </div>
      {error && (
        <p role="alert" className="mt-3 text-sm text-destructive-ink">
          {error}
        </p>
      )}
      <Modal
        isOpen={asking}
        onClose={saving ? () => {} : () => setAsking(false)}
        title={t('confirmTitle')}
      >
        <div className="space-y-3 text-sm text-muted-foreground">
          <p>{t('confirmStops')}</p>
          <p>{t('confirmStill')}</p>
          <p>{t('confirmUndo')}</p>
        </div>
        <div className="mt-6 flex flex-wrap justify-end gap-3">
          <Button variant="outline" onClick={() => setAsking(false)} disabled={saving}>
            {t('cancel')}
          </Button>
          <Button
            variant="destructive"
            onClick={() => save('suspended')}
            isLoading={saving}
            disabled={saving}
          >
            {t('confirmBlock')}
          </Button>
        </div>
      </Modal>
    </div>
  );
}
