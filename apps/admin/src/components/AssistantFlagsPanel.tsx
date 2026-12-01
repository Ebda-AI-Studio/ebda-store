'use client';

/**
 * Super-admin panel for the PLATFORM assistant switches: GET / PUT /api/v1/admin/assistant/flags (the same API that was only reachable from a
 * browser console). Edits the global stop switch + mode, the shadow flag, the product-level stop and the stopped tools.
 *
 * Step-up: the PUT sits behind `requireRecentLogin` on the server. A stale session answers 403 STEP_UP_REQUIRED and `apiPut` opens the shared
 * step-up dialog (lib/step-up.ts, confirm in place), then retries once, so this panel never handles the prompt itself: a cancelled prompt
 * comes back as an error and NOTHING is saved (the form keeps the edit).
 *
 * The PUT REPLACES `global`, so the panel always sends the whole object (stop, mode, shadow), never a single field.
 * Per-store modes are a different control (store dashboard, AssistantMode); this panel does not touch them.
 */
import { useCallback, useEffect, useState } from 'react';
import { useToast } from '@ebda/ui';
import { Button } from '@/components/ui/Button';
import { FIELD_CLASSES, TEXTAREA_CLASSES } from '@/components/ui/tokens';
import { useConfirm } from '@/hooks/useConfirm';
import { apiGet, apiPut } from '../lib/api';
import { useT } from '../i18n/useT';
import { Toggle } from './Toggle';

const ASSISTANT_MODES = ['off', 'answer-only', 'suggest', 'act'] as const;
type Mode = (typeof ASSISTANT_MODES)[number];
/** The "not set" mode: the platform flag is absent, each store's own mode decides. */
const INHERIT = '';

type Flags = {
  global: { kill?: boolean; mode?: Mode };
  product: { kill?: boolean };
  killedTools: string[];
  shadow?: boolean;
};
const ENDPOINT = '/api/v1/admin/assistant/flags';
const TOOL_NAME = /^[A-Za-z0-9_.:-]{1,64}$/;
const MAX_TOOLS = 100;

const parseTools = (raw: string): string[] => [
  ...new Set(
    raw
      .split(/[\s,]+/)
      .map(s => s.trim())
      .filter(Boolean)
  ),
];

function Row({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-3">
      <label
        htmlFor={id}
        className="flex min-h-11 flex-1 flex-col justify-center text-sm text-foreground"
      >
        <span className="font-medium">{label}</span>
        {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
      </label>
      {children}
    </div>
  );
}

export function AssistantFlagsPanel() {
  const t = useT('platformSettings');
  const askConfirm = useConfirm();
  const { success: toastSuccess, error: toastError } = useToast();
  const [saved, setSaved] = useState<Flags | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [mode, setMode] = useState<Mode | typeof INHERIT>(INHERIT);
  const [shadow, setShadow] = useState(false);
  const [productStopped, setProductStopped] = useState(false);
  const [tools, setTools] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const apply = useCallback((f: Flags) => {
    setSaved(f);
    setStopped(f.global.kill === true);
    setMode(f.global.mode ?? INHERIT);
    setShadow(f.shadow === true);
    setProductStopped(f.product.kill === true);
    setTools((f.killedTools ?? []).join('\n'));
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    const { data, error } = await apiGet<Flags>(ENDPOINT);
    if (error || !data) setLoadError(true);
    else apply(data);
    setLoading(false);
  }, [apply]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    setFormError(null);
    const list = parseTools(tools);
    if (list.length > MAX_TOOLS || list.some(n => !TOOL_NAME.test(n))) {
      return setFormError(t('assistant.invalidTools', { max: MAX_TOOLS }));
    }
    const wasStopped = saved?.global.kill === true;
    // What every merchant's assistant may do changes: always say what, and name the heavier changes.
    const ok = await askConfirm({
      object: t('assistant.confirmObject'),
      consequence:
        stopped && !wasStopped
          ? t('assistant.confirmStop')
          : !stopped && wasStopped
            ? t('assistant.confirmResume')
            : t('assistant.confirmChange'),
      confirmLabel: t('assistant.confirmAction'),
      tone: stopped && !wasStopped ? 'danger' : 'default',
    });
    if (!ok) return;
    setSaving(true);
    const { data, error } = await apiPut<Flags>(ENDPOINT, {
      global: {
        ...(stopped ? { kill: true } : {}),
        ...(mode ? { mode } : {}),
        ...(shadow ? { shadow: true } : {}),
      },
      product: productStopped ? { kill: true } : { kill: false },
      killedTools: list,
    });
    setSaving(false);
    if (error || !data) {
      const message = error?.message ?? '';
      setFormError(t('assistant.saveFailed', { message }));
      toastError(t('assistant.saveFailed', { message }));
      return;
    }
    apply(data);
    toastSuccess(t('assistant.saved'));
  };

  if (loading) {
    return <div className="p-4 sm:p-6 text-sm text-muted-foreground">{t('loading')}</div>;
  }
  if (loadError) {
    return (
      <div className="space-y-2 p-4 sm:p-6">
        <p role="alert" className="text-sm text-destructive-ink">
          {t('assistant.loadFailed')}
        </p>
        <Button onClick={() => void load()}>{t('assistant.retry')}</Button>
      </div>
    );
  }

  return (
    <div className="ebda-page-reading ebda-page-center pb-4 sm:pb-6">
      <section
        aria-labelledby="assistant-flags-title"
        className="w-full space-y-4 rounded-md border border-border bg-card p-4"
      >
        <div>
          <h2 id="assistant-flags-title" className="text-base font-semibold text-foreground">
            {t('assistant.title')}
          </h2>
          <p className="text-sm text-muted-foreground">{t('assistant.explain')}</p>
        </div>

        <Row id="assistant-stop" label={t('assistant.stop')} hint={t('assistant.stopHint')}>
          <Toggle
            id="assistant-stop"
            checked={stopped}
            onChange={setStopped}
            disabled={saving}
            label={t('assistant.stop')}
          />
        </Row>

        <label className="block text-sm">
          <span className="mb-1 block font-medium text-foreground">{t('assistant.mode')}</span>
          <select
            aria-label={t('assistant.mode')}
            className={FIELD_CLASSES}
            value={mode}
            disabled={saving}
            onChange={e => setMode(e.target.value as Mode | typeof INHERIT)}
          >
            <option value={INHERIT}>{t('assistant.modes.inherit')}</option>
            {ASSISTANT_MODES.map(m => (
              <option key={m} value={m}>
                {t(`assistant.modes.${m}`)}
              </option>
            ))}
          </select>
          <span className="mt-1 block text-xs text-muted-foreground">
            {t('assistant.modeHint')}
          </span>
        </label>

        <Row
          id="assistant-product-stop"
          label={t('assistant.productStop')}
          hint={t('assistant.productStopHint')}
        >
          <Toggle
            id="assistant-product-stop"
            checked={productStopped}
            onChange={setProductStopped}
            disabled={saving}
            label={t('assistant.productStop')}
          />
        </Row>

        <Row id="assistant-shadow" label={t('assistant.shadow')} hint={t('assistant.shadowHint')}>
          <Toggle
            id="assistant-shadow"
            checked={shadow}
            onChange={setShadow}
            disabled={saving}
            label={t('assistant.shadow')}
          />
        </Row>

        <label className="block text-sm">
          <span className="mb-1 block font-medium text-foreground">{t('assistant.tools')}</span>
          <textarea
            aria-label={t('assistant.tools')}
            dir="ltr"
            className={TEXTAREA_CLASSES}
            value={tools}
            disabled={saving}
            onChange={e => setTools(e.target.value)}
          />
          <span className="mt-1 block text-xs text-muted-foreground">
            {t('assistant.toolsHint')}
          </span>
        </label>

        {formError && (
          <p role="alert" className="text-sm text-destructive-ink">
            {formError}
          </p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground">{t('assistant.stepUpNote')}</p>
          <Button onClick={save} disabled={saving}>
            {saving ? t('assistant.saving') : t('assistant.save')}
          </Button>
        </div>
      </section>
    </div>
  );
}
