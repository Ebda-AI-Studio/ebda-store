'use client';

/**
 * Super-admin switch for the setup, trial and first-order mails of all shops: GET / PUT /api/v1/admin/owner-mails (Ruling LIFE-2).
 * The switch shows what the server has: it moves only after the change is confirmed and saved.
 */
import { useCallback, useEffect, useState } from 'react';
import type { OwnerMailsSwitch } from '@ebda/shared';
import { useToast } from '@ebda/ui';
import { Button } from '@/components/ui/Button';
import { useConfirm } from '@/hooks/useConfirm';
import { apiGet, apiPut } from '../lib/api';
import { useT } from '../i18n/useT';
import { Toggle } from './Toggle';

const ENDPOINT = '/api/v1/admin/owner-mails';

export function OwnerMailsPanel() {
  const t = useT('platformSettings');
  const askConfirm = useConfirm();
  const { success: toastSuccess, error: toastError } = useToast();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const { data, error } = await apiGet<OwnerMailsSwitch>(ENDPOINT);
    setEnabled(error || !data ? null : data.enabled);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const change = async (next: boolean) => {
    const ok = await askConfirm({
      object: t('ownerMails.title'),
      consequence: next ? t('ownerMails.confirmOn') : t('ownerMails.confirmOff'),
      confirmLabel: next ? t('ownerMails.turnOn') : t('ownerMails.turnOff'),
      tone: next ? 'default' : 'danger',
    });
    if (!ok) return;
    setSaving(true);
    const { data, error } = await apiPut<OwnerMailsSwitch>(ENDPOINT, { enabled: next });
    setSaving(false);
    if (error || !data) {
      toastError(t('ownerMails.saveFailed', { message: error?.message ?? '' }));
      return;
    }
    setEnabled(data.enabled);
    toastSuccess(data.enabled ? t('ownerMails.savedOn') : t('ownerMails.savedOff'));
  };

  if (loading) return <div className="text-sm text-muted-foreground">{t('loading')}</div>;
  if (enabled === null) {
    return (
      <section className="w-full space-y-3 rounded-md border border-border bg-card p-4">
        <h2 className="text-base font-semibold text-foreground">{t('ownerMails.title')}</h2>
        <p role="alert" className="text-sm text-destructive-ink">
          {t('ownerMails.loadFailed')}
        </p>
        <Button onClick={() => void load()}>{t('ownerMails.retry')}</Button>
      </section>
    );
  }
  return (
    <section
      aria-labelledby="owner-mails-title"
      className="w-full space-y-4 rounded-md border border-border bg-card p-4"
    >
      <div>
        <h2 id="owner-mails-title" className="text-base font-semibold text-foreground">
          {t('ownerMails.title')}
        </h2>
        <p className="text-sm text-muted-foreground">{t('ownerMails.explain')}</p>
      </div>
      <div className="flex min-h-11 items-center gap-3">
        <Toggle
          checked={enabled}
          onChange={next => void change(next)}
          disabled={saving}
          label={t('ownerMails.enabled')}
        />
        <span className="text-sm text-foreground">{t('ownerMails.enabled')}</span>
      </div>
    </section>
  );
}
