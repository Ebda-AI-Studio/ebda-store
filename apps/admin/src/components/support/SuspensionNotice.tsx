'use client';

/**
 * Shown on every store page while the store is suspended (SELF-SERVICE A13): the reason staff recorded, and one
 * appeal form. Renders nothing for a store that is not suspended (the API answers 200 `{ suspended: false }`). Staff decide the appeal.
 */
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/useT';
import { apiGetQuiet } from '@/lib/api';
import { RequestForm } from './RequestForm';

type SuspensionReply = { suspended: false } | (Suspension & { suspended: true });

interface Suspension {
  kind: 'policy' | 'billing';
  reason: string | null;
  suspendedAt: string | null;
  appeal: { status: string; createdAt: string } | null;
}

/**
 * Every admin page mounts AdminLayout (the route's loading.tsx skeleton and then the page), so the same read fired twice per
 * navigation. Share one read per store for a few seconds. Staleness class BOUNDED: the banner is informational (the
 * API enforces the suspension on every write itself); the residual window is SHARE_MS after a status flip.
 */
const SHARE_MS = 10_000;
const reads = new Map<string, { at: number; p: Promise<Suspension | null> }>();
function readSuspension(storeId: string): Promise<Suspension | null> {
  const hit = reads.get(storeId);
  if (hit && Date.now() - hit.at < SHARE_MS) return hit.p;
  const p = apiGetQuiet<SuspensionReply>(`/api/v1/stores/${storeId}/suspension`).then(r =>
    r.data && r.data.suspended ? r.data : null
  );
  reads.set(storeId, { at: Date.now(), p });
  return p;
}

export function SuspensionNotice({ storeId }: { storeId: string }) {
  const t = useT('components.support');
  const [s, setS] = useState<Suspension | null>(null);
  const [form, setForm] = useState(false);

  useEffect(() => {
    if (!storeId) return;
    let live = true;
    void readSuspension(storeId).then(r => {
      if (live) setS(r);
    });
    return () => {
      live = false;
    };
  }, [storeId]);

  if (!s) return null;
  return (
    <section
      id="suspension-notice"
      role="alert"
      className="border-b border-destructive/30 bg-destructive/10 px-4 py-3 text-sm lg:px-6"
    >
      <p className="font-semibold text-destructive-ink">{t('suspended.title')}</p>
      <p className="mt-1 text-foreground">
        {s.reason ? t(`suspended.reason.${s.kind}`, { reason: s.reason }) : t('suspended.noReason')}
      </p>
      {s.kind === 'billing' ? (
        <p className="mt-1 text-muted-foreground">{t('suspended.billingHint')}</p>
      ) : s.appeal?.status === 'open' ? (
        <p className="mt-1 text-muted-foreground">{t('suspended.appealOpen')}</p>
      ) : form ? (
        <div className="mt-3 max-w-xl">
          <RequestForm
            mode="appeal"
            storeId={storeId}
            onDone={() =>
              setS({ ...s, appeal: { status: 'open', createdAt: new Date().toISOString() } })
            }
            onCancel={() => setForm(false)}
          />
        </div>
      ) : (
        <Button className="mt-2" variant="outline" type="button" onClick={() => setForm(true)}>
          {t('suspended.appeal')}
        </Button>
      )}
    </section>
  );
}
