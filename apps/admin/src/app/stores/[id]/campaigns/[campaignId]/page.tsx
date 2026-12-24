'use client';

/**
 * /stores/[id]/campaigns/[campaignId] — one page, two modes (D2 plan,
 * docs/plans/done/2026-09-25-email-campaigns.md):
 *
 *   - `status === 'draft'` → EDITOR: bilingual subject/body, locale
 *     strategy, sanitized preview, audience count, AI draft, send test to
 *     me, send now / schedule behind an in-page confirm.
 *   - anything else → DETAIL: read-only summary + per-recipient table +
 *     cancel (scheduled/sending) + delete (cancelled/failed), auto-refreshed
 *     every 10s while the send job is in flight.
 *
 * Feature-gated like the list page (`useRequireFeature('email_campaigns')`).
 * Sanitization happens server-side on save AND again at send
 * (`sanitizeNewsletterHtml`) — the preview iframe below is `sandbox=""` +
 * `srcDoc`, never `dangerouslySetInnerHTML`, same as `newsletter/page.tsx`.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import {
  CAMPAIGN_BODY_MAX,
  CAMPAIGN_NAME_MAX,
  CAMPAIGN_RECIPIENT_STATUSES,
  CAMPAIGN_SUBJECT_MAX,
  isCampaignSendable,
  type CampaignLocaleStrategy,
  type CampaignRecipientStatusValue,
} from '@ebda/shared';
import { useT } from '@/i18n/useT';
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard';
import { formatDateTime } from '@/lib/format';
import { fromStoreInput } from '@/lib/store-time';
import { AdminLayout } from '../../../../../components/AdminLayout';
import { OrderStatusBadge } from '../../../../../components/OrderStatusBadge';
import { apiDelete, apiGet, apiPost, apiPut } from '../../../../../lib/api';
import { useRequireFeature } from '../../../../../hooks/useRequireFeature';
import {
  CAMPAIGN_ERROR_KEYS,
  CAMPAIGN_LAST_ERROR_KEYS,
  CAMPAIGN_RECIPIENT_REASON_KEYS,
} from '../_components/campaignErrorKeys';
import { ConfirmDialog } from '../_components/ConfirmDialog';
import { DataTable, type DataTableColumn } from '@/components/mobile/DataTable';
import { LoadedList } from '@/components/LoadedList';
import { Button } from '@/components/ui/Button';
import { FIELD_CLASSES, TEXTAREA_CLASSES } from '@/components/ui/tokens';
import { ErrorState } from '@/components/ErrorState';

type CampaignStatus = 'draft' | 'scheduled' | 'sending' | 'sent' | 'cancelled' | 'failed';

interface CampaignDetail {
  id: string;
  name: string;
  status: CampaignStatus;
  scheduledAt: string | null;
  sentAt: string | null;
  recipientCount: number;
  sentCount: number;
  failedCount: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  subject: string;
  subjectAr: string | null;
  bodyHtml: string;
  bodyHtmlAr: string | null;
  localeStrategy: CampaignLocaleStrategy;
}

interface StatusCounts {
  queued: number;
  sent: number;
  failed: number;
  bounced: number;
  unsubscribed: number;
}

interface Recipient {
  id: string;
  email: string;
  locale: string;
  status: CampaignRecipientStatusValue;
  error: string | null;
  sentAt: string | null;
  unsubscribedAt: string | null;
  customerId: string | null;
}

interface AudienceInfo {
  count: number;
  /** Who a Send of THIS campaign would still mail: fewer than `count` once it has started. */
  left: number;
  dailyCap: number;
  sentLast24h: number;
  remainingToday: number;
}

interface FormState {
  name: string;
  subject: string;
  subjectAr: string;
  bodyHtml: string;
  bodyHtmlAr: string;
  localeStrategy: CampaignLocaleStrategy;
}

const ERROR_KEYS = CAMPAIGN_ERROR_KEYS;

function formFromCampaign(c: CampaignDetail): FormState {
  return {
    name: c.name,
    subject: c.subject,
    subjectAr: c.subjectAr ?? '',
    bodyHtml: c.bodyHtml,
    bodyHtmlAr: c.bodyHtmlAr ?? '',
    localeStrategy: c.localeStrategy,
  };
}

function snapshotOf(f: FormState): string {
  return JSON.stringify(f);
}

type PendingAction = 'sendNow' | 'schedule' | 'delete' | 'cancel' | null;

/** The message is at the top and Send at the bottom: bring it on the screen when it appears. */
const showAlert = (el: HTMLElement | null) => el?.scrollIntoView?.({ block: 'center' });

export default function CampaignDetailPage() {
  const { gate } = useRequireFeature('email_campaigns');

  const params = useParams();
  const router = useRouter();
  const storeId = params?.id as string;
  const campaignId = params?.campaignId as string;
  const t = useT('campaigns.editor');
  const tD = useT('campaigns.detail');
  const tErr = useT('campaigns.errors');
  const tRecipientStatus = useT('campaigns.recipientStatus');
  const tReason = useT('campaigns.recipientReason');
  const tc = useT('common');

  const [campaign, setCampaign] = useState<CampaignDetail | null>(null);
  const [statusCounts, setStatusCounts] = useState<StatusCounts | null>(null);
  // DELETE refuses a campaign with any recipient `sentAt` — send history is
  // permanent (#1951). The API reports that exact predicate; an older API
  // without the field falls back to the campaign's own sent counter.
  const [hasSendHistory, setHasSendHistory] = useState(false);
  const [form, setForm] = useState<FormState | null>(null);
  const [savedSnapshot, setSavedSnapshot] = useState<string>('');
  const [audience, setAudience] = useState<AudienceInfo | null>(null);
  const [checkingAudience, setCheckingAudience] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [testSending, setTestSending] = useState(false);
  const [testResult, setTestResult] = useState<{ sentTo: string; locales: string[] } | null>(null);
  const [sendSubmitting, setSendSubmitting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingAction>(null);
  const [scheduleInput, setScheduleInput] = useState('');
  const [previewEn, setPreviewEn] = useState(false);
  const [previewAr, setPreviewAr] = useState(false);
  const [showAiBox, setShowAiBox] = useState(false);
  const [aiBrief, setAiBrief] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  // Recipients (detail mode only)
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [recipientsCursor, setRecipientsCursor] = useState<string | null>(null);
  const [recipientsError, setRecipientsError] = useState<string | null>(null);
  const [recipientsLoading, setRecipientsLoading] = useState(false);
  const [recipientsLoadingMore, setRecipientsLoadingMore] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'' | CampaignRecipientStatusValue>('');

  const mapError = useCallback(
    (code: string | undefined, message: string) => {
      if (code && ERROR_KEYS[code]) return tErr(ERROR_KEYS[code]);
      return message;
    },
    [tErr]
  );

  const fetchCampaign = useCallback(async () => {
    const { data, error: err } = await apiGet<{
      campaign: CampaignDetail;
      statusCounts: StatusCounts;
      hasSendHistory?: boolean;
    }>(`/api/v1/stores/${storeId}/campaigns/${campaignId}`);
    if (err) {
      setLoadError(err.message || tD('loadFailed'));
      return;
    }
    if (data) {
      setCampaign(data.campaign);
      setStatusCounts(data.statusCounts);
      setHasSendHistory(data.hasSendHistory ?? data.campaign.sentCount > 0);
      const f = formFromCampaign(data.campaign);
      setForm(f);
      setSavedSnapshot(snapshotOf(f));
    }
  }, [storeId, campaignId, tD]);

  const [audienceError, setAudienceError] = useState<string | null>(null);
  const fetchAudience = useCallback(async () => {
    const { data, error: failed } = await apiGet<AudienceInfo>(
      `/api/v1/stores/${storeId}/campaigns/audience?campaignId=${campaignId}`
    );
    setAudienceError(failed ? failed.message : null);
    if (data) setAudience(data);
    return data;
  }, [storeId, campaignId]);

  // The number in the dialog is asked for when it opens: the page may have been open since before the campaign stopped.
  const openSend = async (action: 'sendNow' | 'schedule') => {
    setError(null);
    setCheckingAudience(true);
    const known = await fetchAudience();
    setCheckingAudience(false);
    if (!known) setError(t('audienceLoadFailed'));
    else if (known.count > 0 && known.left === 0) setError(tErr('nobodyLeft'));
    else setPendingAction(action);
  };

  const fetchRecipients = useCallback(
    async (opts: {
      reset: boolean;
      cursor?: string | null;
      status: '' | CampaignRecipientStatusValue;
    }) => {
      if (opts.reset) setRecipientsLoading(true);
      else setRecipientsLoadingMore(true);
      const qs = new URLSearchParams();
      if (opts.status) qs.set('status', opts.status);
      if (!opts.reset && opts.cursor) qs.set('cursor', opts.cursor);
      const { data, error: err } = await apiGet<{
        recipients: Recipient[];
        nextCursor: string | null;
      }>(`/api/v1/stores/${storeId}/campaigns/${campaignId}/recipients?${qs.toString()}`);
      setRecipientsError(err ? err.message : null);
      if (err && opts.reset) {
        // The rows on screen belong to the previous filter.
        setRecipients([]);
        setRecipientsCursor(null);
      }
      if (data) {
        setRecipients(prev => (opts.reset ? data.recipients : [...prev, ...data.recipients]));
        setRecipientsCursor(data.nextCursor);
      }
      setRecipientsLoading(false);
      setRecipientsLoadingMore(false);
    },
    [storeId, campaignId]
  );

  useEffect(() => {
    if (!storeId || !campaignId) return;
    (async () => {
      setLoading(true);
      await Promise.all([fetchCampaign(), fetchAudience()]);
      setLoading(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeId, campaignId]);

  // Recipients load once the campaign is known to be non-draft, and again
  // whenever the status filter changes.
  useEffect(() => {
    if (!campaign || campaign.status === 'draft') return;
    void fetchRecipients({ reset: true, status: statusFilter });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaign?.status, statusFilter]);

  // Auto-refresh the summary every 10s while the send job may still be
  // moving (scheduled → sending → sent/failed). Deliberately keyed on
  // `campaign?.status` only — re-arming the interval on every other field
  // change (recipientCount, etc.) would restart the 10s clock on each poll.
  useEffect(() => {
    if (!campaign) return;
    if (campaign.status !== 'scheduled' && campaign.status !== 'sending') return;
    const id = setInterval(() => {
      void fetchCampaign();
    }, 10_000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaign?.status, fetchCampaign]);

  const isDirty = useMemo(
    () => (form ? snapshotOf(form) !== savedSnapshot : false),
    [form, savedSnapshot]
  );
  useUnsavedChangesGuard(isDirty);

  const sendable = useMemo(
    () =>
      form
        ? isCampaignSendable({
            subject: form.subject,
            subjectAr: form.subjectAr,
            bodyHtml: form.bodyHtml,
            bodyHtmlAr: form.bodyHtmlAr,
          })
        : false,
    [form]
  );

  const save = useCallback(async (): Promise<boolean> => {
    if (!form) return false;
    setSaving(true);
    setError(null);
    const body = {
      name: form.name.trim(),
      subject: form.subject.trim(),
      subjectAr: form.subjectAr.trim() || null,
      bodyHtml: form.bodyHtml,
      bodyHtmlAr: form.bodyHtmlAr.trim() || null,
      localeStrategy: form.localeStrategy,
      audience: { source: 'newsletter' as const },
    };
    const { data, error: err } = await apiPut<{ campaign: CampaignDetail }>(
      `/api/v1/stores/${storeId}/campaigns/${campaignId}`,
      body
    );
    setSaving(false);
    if (err) {
      setError(mapError(err.code, err.message || t('saveFailed')));
      return false;
    }
    if (data?.campaign) {
      setCampaign(data.campaign);
      setSavedSnapshot(snapshotOf(formFromCampaign(data.campaign)));
    }
    return true;
  }, [form, storeId, campaignId, mapError, t]);

  const submitAiDraft = async () => {
    setAiLoading(true);
    setAiError(null);
    const { data, error: err } = await apiPost<{
      suggestion: { subject: string; subjectAr: string; bodyHtml: string; bodyHtmlAr: string };
      cached: boolean;
    }>(`/api/v1/stores/${storeId}/campaigns/ai-draft`, { brief: aiBrief.trim() });
    setAiLoading(false);
    if (err) {
      setAiError(err.message || t('aiDraftFailed'));
      return;
    }
    if (data?.suggestion) {
      setForm(f =>
        f
          ? {
              ...f,
              subject: data.suggestion.subject,
              subjectAr: data.suggestion.subjectAr,
              bodyHtml: data.suggestion.bodyHtml,
              bodyHtmlAr: data.suggestion.bodyHtmlAr,
            }
          : f
      );
      setShowAiBox(false);
      setAiBrief('');
    }
  };

  const sendTest = async () => {
    setError(null);
    setTestResult(null);
    if (isDirty) {
      const ok = await save();
      if (!ok) return;
    }
    setTestSending(true);
    const { data, error: err } = await apiPost<{ sentTo: string; locales: string[] }>(
      `/api/v1/stores/${storeId}/campaigns/${campaignId}/test`
    );
    setTestSending(false);
    if (err) {
      setError(mapError(err.code, err.message || t('testFailed')));
      return;
    }
    if (data) setTestResult(data);
  };

  const confirmSend = async () => {
    setError(null);
    if (isDirty) {
      const ok = await save();
      if (!ok) {
        setPendingAction(null);
        return;
      }
    }
    setSendSubmitting(true);
    const scheduledAtIso =
      pendingAction === 'schedule' && scheduleInput
        ? fromStoreInput(scheduleInput).toISOString()
        : undefined;
    const { data, error: err } = await apiPost<{
      status: string;
      scheduledAt: string;
      audience: number;
    }>(
      `/api/v1/stores/${storeId}/campaigns/${campaignId}/send`,
      scheduledAtIso ? { scheduledAt: scheduledAtIso } : {}
    );
    setSendSubmitting(false);
    setPendingAction(null);
    if (err) {
      setError(mapError(err.code, err.message || t('sendFailed')));
      return;
    }
    if (data) await fetchCampaign();
  };

  const confirmDelete = async () => {
    setDeleting(true);
    const { error: err } = await apiDelete(`/api/v1/stores/${storeId}/campaigns/${campaignId}`);
    setDeleting(false);
    setPendingAction(null);
    if (err) {
      setError(mapError(err.code, err.message || t('deleteFailed')));
      return;
    }
    router.push(`/stores/${storeId}/campaigns`);
  };

  const confirmCancel = async () => {
    setCancelling(true);
    const { error: err } = await apiPost(
      `/api/v1/stores/${storeId}/campaigns/${campaignId}/cancel`
    );
    setCancelling(false);
    setPendingAction(null);
    if (err) {
      setError(mapError(err.code, err.message || tD('cancelFailed')));
      return;
    }
    await fetchCampaign();
  };

  if (gate) return gate;

  // ONE back control (PAGE-HEADER-BACK-1): the header breadcrumb, never a second link in the body.
  const parent = { label: tc('back'), href: `/stores/${storeId}/campaigns` };

  if (loading || !form) {
    return (
      <AdminLayout title={t('loadingTitle')} mode="store_admin" storeId={storeId} parent={parent}>
        <div className="mx-auto page-reading px-4 py-6">
          <p className="py-12 text-center text-sm text-muted-foreground">{tc('loading')}</p>
        </div>
      </AdminLayout>
    );
  }

  if (loadError || !campaign) {
    return (
      <AdminLayout title={t('loadingTitle')} mode="store_admin" storeId={storeId} parent={parent}>
        <div className="mx-auto page-reading px-4 py-6">
          <div
            role="alert"
            className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive-ink"
          >
            {loadError || tD('loadFailed')}
          </div>
        </div>
      </AdminLayout>
    );
  }

  const lastErrorText = (code: string) =>
    CAMPAIGN_LAST_ERROR_KEYS[code] ? tErr(CAMPAIGN_LAST_ERROR_KEYS[code]) : code;
  const isDraft = campaign.status === 'draft';

  // Cards on a phone: in a wide table the reason was off the screen.
  const recipientColumns: DataTableColumn<Recipient>[] = [
    {
      header: tD('colEmail'),
      primaryOnMobile: true,
      cell: r => <span className="break-all font-mono text-sm md:break-normal">{r.email}</span>,
    },
    { header: tD('colLocale'), cell: r => <span className="uppercase">{r.locale}</span> },
    {
      header: tD('colStatus'),
      cell: r => <OrderStatusBadge status={r.status} family="campaignRecipient" />,
    },
    {
      header: tD('colSentAt'),
      cell: r => (
        <span className="text-muted-foreground">
          {r.unsubscribedAt
            ? tD('unsubscribedAtValue', { date: formatDateTime(r.unsubscribedAt) })
            : formatDateTime(r.sentAt)}
        </span>
      ),
    },
    {
      header: tD('colError'),
      cell: r => {
        if (!r.error) return '—';
        const known = CAMPAIGN_RECIPIENT_REASON_KEYS[r.error];
        return (
          <div className="text-sm text-destructive-ink">
            <p>{tReason(known ?? 'notSent')}</p>
            {!known && (
              <p className="text-muted-foreground">
                <bdi dir="ltr">{r.error}</bdi>
              </p>
            )}
          </div>
        );
      },
    },
  ];

  // A campaign that stopped half-way goes on with the rest; its texts name them, never the whole list again.
  const left = audience?.left ?? audience?.count ?? 0;
  const resuming = !!audience && audience.left < audience.count;
  // Read and shown on the store's clock, so the confirmation repeats the hour that was picked.
  const scheduleDate = scheduleInput
    ? formatDateTime(fromStoreInput(scheduleInput).toISOString())
    : '';
  const sendDescription =
    pendingAction === 'schedule'
      ? t(resuming ? 'confirmResumeScheduleDescription' : 'confirmScheduleDescription', {
          count: left,
          date: scheduleDate,
        })
      : t(resuming ? 'confirmResumeNowDescription' : 'confirmSendNowDescription', {
          count: left,
        });

  return (
    <AdminLayout
      title={campaign.name}
      subtitle={isDraft ? t('subtitleEditor') : tD('subtitleDetail')}
      mode="store_admin"
      storeId={storeId}
      parent={parent}
    >
      <div className="mx-auto page-reading px-4 pb-16 pt-4">
        <div className="mb-4 flex items-center justify-end">
          <OrderStatusBadge status={campaign.status} family="campaign" />
        </div>

        {audienceError !== null && (
          <ErrorState compact message={audienceError} onRetry={() => void fetchAudience()} />
        )}

        {error && (
          <div
            ref={showAlert}
            role="alert"
            className="mb-4 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive-ink"
          >
            {error}
          </div>
        )}

        {isDraft ? (
          <div className="space-y-5">
            {/* "Press Send to continue with the rest": not when there is no rest */}
            {campaign.lastError && !(resuming && left === 0) && (
              <p
                role="status"
                className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm text-foreground"
              >
                {lastErrorText(campaign.lastError)}
              </p>
            )}
            <label className="block">
              <span className="mb-1 block text-sm font-medium">{t('name')}</span>
              <input
                value={form.name}
                maxLength={CAMPAIGN_NAME_MAX}
                onChange={e => setForm(f => (f ? { ...f, name: e.target.value } : f))}
                className={FIELD_CLASSES}
              />
            </label>

            {/* AI draft */}
            <div className="rounded-md border border-dashed border-border p-3">
              {!showAiBox ? (
                <Button variant="link" size="sm" type="button" onClick={() => setShowAiBox(true)}>
                  {t('aiDraftOpen')}
                </Button>
              ) : (
                <div className="space-y-2">
                  <label className="block">
                    <span className="mb-1 block text-sm font-medium">{t('aiDraftLabel')}</span>
                    <textarea
                      value={aiBrief}
                      onChange={e => setAiBrief(e.target.value)}
                      minLength={3}
                      maxLength={500}
                      rows={3}
                      placeholder={t('aiDraftPlaceholder')}
                      className={`${TEXTAREA_CLASSES} resize-y`}
                    />
                  </label>
                  {aiError && <p className="text-xs text-destructive-ink">{aiError}</p>}
                  <div className="flex justify-end gap-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      type="button"
                      onClick={() => {
                        setShowAiBox(false);
                        setAiBrief('');
                        setAiError(null);
                      }}
                      disabled={aiLoading}
                    >
                      {tc('cancel')}
                    </Button>
                    <Button
                      variant="default"
                      size="sm"
                      type="button"
                      onClick={() => void submitAiDraft()}
                      disabled={
                        aiLoading || aiBrief.trim().length < 3 || aiBrief.trim().length > 500
                      }
                    >
                      {aiLoading ? t('aiDraftGenerating') : t('aiDraftGenerate')}
                    </Button>
                  </div>
                </div>
              )}
            </div>

            {/* EN panel */}
            <div className="rounded-md border border-border p-3 space-y-2">
              <h3 className="text-sm font-semibold">{t('englishPanel')}</h3>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-muted-foreground">
                  {t('subject')}
                </span>
                <input
                  value={form.subject}
                  maxLength={CAMPAIGN_SUBJECT_MAX}
                  onChange={e => setForm(f => (f ? { ...f, subject: e.target.value } : f))}
                  className={FIELD_CLASSES}
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-muted-foreground">
                  {t('body')}
                </span>
                <textarea
                  value={form.bodyHtml}
                  maxLength={CAMPAIGN_BODY_MAX}
                  onChange={e => setForm(f => (f ? { ...f, bodyHtml: e.target.value } : f))}
                  rows={8}
                  className={`${TEXTAREA_CLASSES} font-mono resize-y`}
                />
              </label>
              {form.bodyHtml.trim() && (
                <div>
                  <Button
                    variant="link"
                    size="sm"
                    type="button"
                    onClick={() => setPreviewEn(p => !p)}
                  >
                    {previewEn ? t('previewHide') : t('previewShow')}
                  </Button>
                  {previewEn && (
                    <div className="mt-2 overflow-hidden rounded-md border border-border bg-white">
                      <iframe
                        title={t('previewTitleEn')}
                        sandbox=""
                        srcDoc={form.bodyHtml}
                        className="h-64 w-full border-0"
                      />
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* AR panel */}
            <div className="rounded-md border border-border p-3 space-y-2">
              <h3 className="text-sm font-semibold">{t('arabicPanel')}</h3>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-muted-foreground">
                  {t('subject')}
                </span>
                <input
                  value={form.subjectAr}
                  dir="rtl"
                  maxLength={CAMPAIGN_SUBJECT_MAX}
                  onChange={e => setForm(f => (f ? { ...f, subjectAr: e.target.value } : f))}
                  className={FIELD_CLASSES}
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-muted-foreground">
                  {t('body')}
                </span>
                <textarea
                  value={form.bodyHtmlAr}
                  dir="rtl"
                  maxLength={CAMPAIGN_BODY_MAX}
                  onChange={e => setForm(f => (f ? { ...f, bodyHtmlAr: e.target.value } : f))}
                  rows={8}
                  className={`${TEXTAREA_CLASSES} font-mono resize-y`}
                />
              </label>
              {form.bodyHtmlAr.trim() && (
                <div>
                  <Button
                    variant="link"
                    size="sm"
                    type="button"
                    onClick={() => setPreviewAr(p => !p)}
                  >
                    {previewAr ? t('previewHide') : t('previewShow')}
                  </Button>
                  {previewAr && (
                    <div className="mt-2 overflow-hidden rounded-md border border-border bg-white">
                      <iframe
                        title={t('previewTitleAr')}
                        sandbox=""
                        srcDoc={form.bodyHtmlAr}
                        dir="rtl"
                        className="h-64 w-full border-0"
                      />
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Locale strategy */}
            <label className="block">
              <span className="mb-1 block text-sm font-medium">{t('localeStrategy')}</span>
              <select
                value={form.localeStrategy}
                onChange={e =>
                  setForm(f =>
                    f ? { ...f, localeStrategy: e.target.value as CampaignLocaleStrategy } : f
                  )
                }
                className={FIELD_CLASSES}
              >
                <option value="subscriber">{t('localeStrategySubscriber')}</option>
                <option value="en">{t('localeStrategyEn')}</option>
                <option value="ar">{t('localeStrategyAr')}</option>
              </select>
              <span className="mt-1 block text-xs text-muted-foreground">
                {t('localeStrategyHint')}
              </span>
            </label>

            {/* Audience */}
            {audience && (
              <div className="rounded-md border border-border bg-muted/30 p-3 text-sm">
                <p className="font-medium text-foreground">
                  {resuming
                    ? t('audienceLeft', { count: audience.left })
                    : t('audienceCount', { count: audience.count })}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {t('audienceRemaining', {
                    remaining: audience.remainingToday,
                    cap: audience.dailyCap,
                  })}
                </p>
              </div>
            )}

            {!sendable && <p className="text-xs text-muted-foreground">{t('notSendableHint')}</p>}

            <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
              <Button
                variant="default"
                size="md"
                type="button"
                onClick={() => void save()}
                disabled={saving || !isDirty}
              >
                {saving ? tc('saving') : tc('save')}
              </Button>
              <Button
                variant="outline"
                size="md"
                type="button"
                onClick={() => void sendTest()}
                disabled={testSending || !sendable}
              >
                {testSending ? t('sendingTest') : t('sendTest')}
              </Button>
              <Button
                variant="outline"
                size="md"
                className="ms-auto border-destructive/40 text-destructive-ink"
                type="button"
                onClick={() => setPendingAction('delete')}
              >
                {t('deleteDraft')}
              </Button>
            </div>

            {testResult && (
              <p className="text-sm text-success-ink">
                {t('testSentTo', {
                  email: testResult.sentTo,
                  locales: testResult.locales.join(', '),
                })}
              </p>
            )}

            {/* Send now / schedule */}
            <div className="rounded-md border border-border p-3 space-y-3">
              <h3 className="text-sm font-semibold">{t('sendHeading')}</h3>
              <Button
                variant="default"
                size="md"
                type="button"
                onClick={() => void openSend('sendNow')}
                disabled={!sendable || checkingAudience}
              >
                {t('sendNow')}
              </Button>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="datetime-local"
                  value={scheduleInput}
                  onChange={e => setScheduleInput(e.target.value)}
                  className={FIELD_CLASSES}
                />
                <Button
                  variant="outline"
                  size="md"
                  type="button"
                  onClick={() => void openSend('schedule')}
                  disabled={!sendable || !scheduleInput || checkingAudience}
                >
                  {t('scheduleButton')}
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-5">
            {/* Read-only summary */}
            <div className="rounded-md border border-border p-4 space-y-2 text-sm">
              <p>
                <span className="font-medium">{tD('subjectEn')}: </span>
                {campaign.subject || '—'}
              </p>
              <p dir="rtl">
                <span className="font-medium">{tD('subjectAr')}: </span>
                {campaign.subjectAr || '—'}
              </p>
              {campaign.scheduledAt && (
                <p>
                  <span className="font-medium">{tD('scheduledAt')}: </span>
                  {formatDateTime(campaign.scheduledAt)}
                </p>
              )}
              {campaign.sentAt && (
                <p>
                  <span className="font-medium">{tD('sentAt')}: </span>
                  {formatDateTime(campaign.sentAt)}
                </p>
              )}
              {campaign.lastError && (
                <p className="text-destructive-ink">
                  <span className="font-medium">{tD('lastError')}: </span>
                  {lastErrorText(campaign.lastError)}
                </p>
              )}
            </div>

            {statusCounts && (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                {(['queued', 'sent', 'failed', 'bounced', 'unsubscribed'] as const).map(key => (
                  <div key={key} className="rounded-md border border-border p-2 text-center">
                    <p className="text-lg font-semibold tabular-nums">{statusCounts[key]}</p>
                    <p className="text-xs text-muted-foreground">{tRecipientStatus(key)}</p>
                  </div>
                ))}
              </div>
            )}

            <div className="flex items-center gap-2 border-t border-border pt-4">
              {(campaign.status === 'scheduled' || campaign.status === 'sending') && (
                <Button
                  variant="outline"
                  size="md"
                  className="border-destructive/40 text-destructive-ink"
                  type="button"
                  onClick={() => setPendingAction('cancel')}
                >
                  {tD('cancelCampaign')}
                </Button>
              )}
              {(campaign.status === 'cancelled' || campaign.status === 'failed') &&
                (hasSendHistory ? (
                  <p className="text-xs text-muted-foreground">{tD('sendHistoryPermanent')}</p>
                ) : (
                  <Button
                    variant="outline"
                    size="md"
                    className="border-destructive/40 text-destructive-ink"
                    type="button"
                    onClick={() => setPendingAction('delete')}
                  >
                    {tc('delete')}
                  </Button>
                ))}
            </div>

            {/* Per-recipient table */}
            <div>
              <div className="mb-2 flex items-center justify-between gap-3">
                <h3 className="shrink-0 text-sm font-semibold">{tD('recipientsHeading')}</h3>
                <select
                  aria-label={tD('colStatus')}
                  value={statusFilter}
                  onChange={e =>
                    setStatusFilter(e.target.value as '' | CampaignRecipientStatusValue)
                  }
                  className={FIELD_CLASSES}
                >
                  <option value="">{tD('allStatuses')}</option>
                  {CAMPAIGN_RECIPIENT_STATUSES.map(s => (
                    <option key={s} value={s}>
                      {tRecipientStatus(s)}
                    </option>
                  ))}
                </select>
              </div>

              {recipientsLoading ? (
                <p className="py-8 text-center text-sm text-muted-foreground">{tc('loading')}</p>
              ) : (
                <LoadedList
                  error={recipientsError}
                  onRetry={() =>
                    void fetchRecipients({
                      reset: recipients.length === 0,
                      cursor: recipientsCursor,
                      status: statusFilter,
                    })
                  }
                  hasRows={recipients.length > 0}
                >
                  {recipients.length === 0 ? (
                    <p className="py-8 text-center text-sm text-muted-foreground">
                      {tD('noRecipients')}
                    </p>
                  ) : (
                    <DataTable<Recipient>
                      ariaLabel={tD('recipientsHeading')}
                      columns={recipientColumns}
                      rows={recipients}
                      rowKey={r => r.id}
                    />
                  )}
                </LoadedList>
              )}

              {recipientsCursor && (
                <div className="mt-3 flex justify-center">
                  <Button
                    variant="outline"
                    size="md"
                    type="button"
                    onClick={() =>
                      void fetchRecipients({
                        reset: false,
                        cursor: recipientsCursor,
                        status: statusFilter,
                      })
                    }
                    disabled={recipientsLoadingMore}
                  >
                    {recipientsLoadingMore ? tc('loading') : tD('loadMore')}
                  </Button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {pendingAction === 'delete' && (
        <ConfirmDialog
          title={t('confirmDeleteTitle')}
          description={t('confirmDeleteDescription')}
          confirmLabel={deleting ? tc('deleting') : tc('delete')}
          cancelLabel={tc('cancel')}
          saving={deleting}
          onCancel={() => setPendingAction(null)}
          onConfirm={() => void confirmDelete()}
        />
      )}

      {pendingAction === 'cancel' && (
        <ConfirmDialog
          title={tD('confirmCancelTitle')}
          description={tD('confirmCancelDescription')}
          confirmLabel={cancelling ? tc('saving') : tD('confirmCancelButton')}
          cancelLabel={tc('cancel')}
          saving={cancelling}
          onCancel={() => setPendingAction(null)}
          onConfirm={() => void confirmCancel()}
        />
      )}

      {(pendingAction === 'sendNow' || pendingAction === 'schedule') && (
        <ConfirmDialog
          title={t('confirmSendTitle')}
          description={sendDescription}
          confirmLabel={sendSubmitting ? t('sending') : t('confirmSendButton')}
          cancelLabel={tc('cancel')}
          saving={sendSubmitting}
          danger={false}
          onCancel={() => setPendingAction(null)}
          onConfirm={() => void confirmSend()}
        />
      )}
    </AdminLayout>
  );
}
