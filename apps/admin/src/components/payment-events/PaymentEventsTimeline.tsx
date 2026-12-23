'use client';

import { Button } from '@/components/ui/Button';
import { storeTimeZone } from '@/lib/store-time';
import { useState, useCallback, useEffect } from 'react';
import { Modal } from '@ebda/ui';
import { apiGet } from '@/lib/api';
import { useT } from '@/i18n/useT';
import { intlLocaleForUi, relativeAgo } from '@/lib/format';
import { minorToDecimalString } from '@ebda/shared';
// a subpath, not the barrel: the words are 1,000 lines the API Worker would otherwise evaluate at startup for nothing
import {
  explainPaymentEvent,
  paymentProviderName,
  paymentStatusWord,
} from '@ebda/shared/payment-event-words';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface PaymentEvent {
  id: string;
  eventType: string;
  fromStatus: string | null;
  toStatus: string | null;
  provider: string | null;
  // The API stores `details` as either a plain string OR a JSON object
  // (e.g. payment-confirm writes `{ source, reason, providerStatus }`).
  // Rendering it raw throws React error #31 — always pass it through
  // `formatDetails` before putting it in JSX.
  details: string | Record<string, unknown> | null;
  triggeredByUserId: string | null;
  occurredAt: string;
  createdAt: string;
}

// The protected endpoint returns the event fields directly in data, not data.event.
interface PaymentEventPayload {
  id: string;
  providerPayload: unknown;
}

type PayloadState =
  | { status: 'loading' | 'failed' | 'empty' }
  | { status: 'ready'; payload: unknown };

// ---------------------------------------------------------------------------
// Event-type label — locale-driven via i18n; falls back to a humanized
// version of the raw event type for anything not in the translated set.
// ---------------------------------------------------------------------------

/** The page's language for the shared payment words (docs/plans/2026-12-17-payment-event-words.md). */
function wordsLocale(): 'en' | 'ar' {
  return intlLocaleForUi().startsWith('ar') ? 'ar' : 'en';
}

// `details` may be a string OR a JSON object (payment-confirm writes
// `{ source, reason, providerStatus }`). Reduce it to a human-readable
// string so it can never be rendered as a raw React child (error #31).
/** A wallet give-back the order's one refundable balance cut short (#659): the merchant settles the rest by hand. */
function walletTrimOf(
  details: unknown
): { planned: number; credited: number; short: number } | null {
  if (!details || typeof details !== 'object') return null;
  const d = details as Record<string, unknown>;
  if (d.reason !== 'wallet_giveback_trimmed') return null;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  return { planned: n(d.planned), credited: n(d.credited), short: n(d.short) };
}

// ---------------------------------------------------------------------------
// Icon selection based on event type
// ---------------------------------------------------------------------------

type IconVariant = 'success' | 'failure' | 'webhook' | 'admin';

/** The icon follows the TONE of the row (what the event's own record proves): only a proven row is a check mark. */
function getIconVariant(tone: 'success' | 'warning' | 'neutral', row: string): IconVariant {
  if (tone === 'success') return 'success';
  if (tone === 'warning') return 'failure';
  return row.startsWith('ignored_') || row === 'message_no_change' || row === 'status_moved'
    ? 'webhook'
    : 'admin';
}

function EventIcon({ variant }: { variant: IconVariant }) {
  // ✅ success — green check
  if (variant === 'success') {
    return (
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-success/10 text-success-ink">
        <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden>
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
        </svg>
      </div>
    );
  }
  // ❌ failure — red X
  if (variant === 'failure') {
    return (
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-destructive/10 text-destructive-ink">
        <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden>
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M6 18L18 6M6 6l12 12"
          />
        </svg>
      </div>
    );
  }
  // 🔄 webhook — refresh arrows
  if (variant === 'webhook') {
    return (
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-info/10 text-info-ink ring-1 ring-inset ring-info/70">
        <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden>
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
          />
        </svg>
      </div>
    );
  }
  // 🔧 admin / reconciliation — wrench-like settings
  return (
    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary-ink">
      <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden>
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={2}
          d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"
        />
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={2}
          d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
        />
      </svg>
    </div>
  );
}

function absoluteTime(iso: string): string {
  return new Date(iso).toLocaleString(intlLocaleForUi('en-GB'), {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: storeTimeZone(),
  });
}

// ---------------------------------------------------------------------------
// Status chip — small pill for fromStatus → toStatus transitions
// ---------------------------------------------------------------------------

function StatusChip({ from, to }: { from: string; to: string }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
      <span>{paymentStatusWord(from, wordsLocale())}</span>
      <svg
        className="h-3 w-3 shrink-0"
        fill="none"
        viewBox="0 0 24 24"
        stroke="currentColor"
        aria-hidden
      >
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
      </svg>
      <span>{paymentStatusWord(to, wordsLocale())}</span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// Provider badge
// ---------------------------------------------------------------------------

function ProviderBadge({ provider }: { provider: string }) {
  const label = paymentProviderName(provider, wordsLocale());
  return (
    <span className="inline-flex items-center rounded-md border border-border bg-background px-1.5 py-0.5 text-xs font-medium text-foreground">
      {label}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Raw payload modal (super_admin only)
// ---------------------------------------------------------------------------

interface PayloadModalProps {
  eventId: string;
  onClose: () => void;
}

function PayloadModal({ eventId, onClose }: PayloadModalProps) {
  const t = useT('components.paymentEventsTimeline');
  const tCommon = useT('common');
  const [state, setState] = useState<PayloadState>({ status: 'loading' });

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const { data, error } = await apiGet<PaymentEventPayload>(
          `/api/v1/payments/events/${eventId}/payload`
        );
        if (!active) return;
        if (error || !data || data.id !== eventId || !('providerPayload' in data)) {
          setState({ status: 'failed' });
        } else if (data.providerPayload === null) {
          setState({ status: 'empty' });
        } else {
          setState({ status: 'ready', payload: data.providerPayload });
        }
      } catch {
        // Keep provider/transport error internals out of the dialog.
        if (active) setState({ status: 'failed' });
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [eventId]);

  return (
    <Modal isOpen onClose={onClose} title={t('rawPayloadModalTitle')} size="lg">
      {state.status === 'loading' && (
        <div
          role="status"
          className="flex items-center justify-center py-10 text-muted-foreground text-sm"
        >
          <svg
            className="me-2 h-4 w-4 animate-spin"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            aria-hidden
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
            />
          </svg>
          {tCommon('loading')}
        </div>
      )}
      {state.status === 'failed' && (
        <p role="alert" className="py-6 text-center text-sm text-destructive-ink">
          {t('payloadLoadFailed')}
        </p>
      )}
      {state.status === 'empty' && (
        <p role="status" className="py-6 text-center text-sm text-muted-foreground">
          {t('payloadUnavailable')}
        </p>
      )}
      {state.status === 'ready' && (
        <pre
          dir="ltr"
          className="mt-2 max-h-[60vh] overflow-auto rounded-lg bg-muted p-4 text-xs text-foreground font-mono whitespace-pre-wrap break-all"
        >
          {JSON.stringify(state.payload, null, 2)}
        </pre>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Single timeline row
// ---------------------------------------------------------------------------

interface EventRowProps {
  event: PaymentEvent;
  isLast: boolean;
  isSuperAdmin: boolean;
}

function EventRow({ event, isLast, isSuperAdmin }: EventRowProps) {
  const t = useT('components.paymentEventsTimeline');
  const [showPayload, setShowPayload] = useState(false);
  // worded from what this event stored (its type, from / to status and details), never from the payment as it is today
  const said = explainPaymentEvent(event, wordsLocale());
  const label = said.headline;
  const iconVariant = getIconVariant(said.tone, said.row);
  const trim = walletTrimOf(event.details);
  const notes = trim
    ? [
        t('walletTrimmed', {
          planned: minorToDecimalString(trim.planned),
          credited: minorToDecimalString(trim.credited),
          short: minorToDecimalString(trim.short),
        }),
      ]
    : said.notes;

  return (
    <li className="relative flex gap-3" data-row={said.row} data-tone={said.tone}>
      {/* Vertical connector line — hidden on last item */}
      {!isLast && <div className="absolute left-4 top-8 bottom-0 w-px bg-border" aria-hidden />}

      <EventIcon variant={iconVariant} />

      <div className="min-w-0 flex-1 pb-5">
        {/* Labels row */}
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="text-sm font-medium text-foreground">{label}</span>
        </div>

        {/* Meta row — chips + time */}
        <div className="mt-1 flex flex-wrap items-center gap-2">
          {/* the chip only when the row proves the movement (a refund request or a held notice stores a `to` that is not one) */}
          {said.chip && <StatusChip from={said.chip.from} to={said.chip.to} />}
          {event.provider && <ProviderBadge provider={event.provider} />}

          {/* Relative time with absolute on hover */}
          <span
            className="text-xs text-muted-foreground cursor-default"
            title={absoluteTime(event.occurredAt)}
          >
            {relativeAgo(event.occurredAt)}
          </span>
        </div>

        {/* details note if present */}
        {notes.length > 0 && (
          <p className="mt-1 text-xs text-muted-foreground">{notes.join('. ')}</p>
        )}
        {/* every other recorded key and value, closed by default */}
        {said.technical.length > 0 && (
          <details className="mt-1 text-xs text-muted-foreground" open={said.technicalOpen}>
            <summary className="cursor-pointer">{t('technicalDetails')}</summary>
            <dl dir="ltr" className="mt-1 space-y-0.5 break-words opacity-80">
              {said.technical.map(([k, v]) => (
                <div key={k}>
                  <dt className="inline font-medium">{k}: </dt>
                  <dd className="inline">{v}</dd>
                </div>
              ))}
            </dl>
          </details>
        )}

        {/* Super-admin raw payload button */}
        {isSuperAdmin && (
          <>
            <Button
              variant="link"
              size="sm"
              type="button"
              onClick={() => setShowPayload(true)}
              className="mt-2 gap-1.5"
            >
              <svg
                className="h-3 w-3"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                aria-hidden
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
                />
              </svg>
              {t('viewRawPayload')}
            </Button>
            {showPayload && (
              <PayloadModal eventId={event.id} onClose={() => setShowPayload(false)} />
            )}
          </>
        )}
      </div>
    </li>
  );
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

interface PaymentEventsTimelineProps {
  paymentId: string;
  userRole?: 'super_admin' | 'store_admin' | 'customer' | 'staff';
}

export function PaymentEventsTimeline({ paymentId, userRole }: PaymentEventsTimelineProps) {
  const t = useT('components.paymentEventsTimeline');
  const [expanded, setExpanded] = useState(false);
  const [events, setEvents] = useState<PaymentEvent[]>([]);
  const [count, setCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [fetched, setFetched] = useState(false);

  const isSuperAdmin = userRole === 'super_admin';

  const fetchEvents = useCallback(async () => {
    if (fetched) return;
    setLoading(true);
    setErr(null);
    try {
      const { data, error } = await apiGet<{ events: PaymentEvent[]; total: number }>(
        `/api/v1/payments/${paymentId}/events`
      );
      if (error || !data) {
        setErr('load-failed');
      } else {
        setEvents(data.events);
        setCount(data.total ?? data.events.length);
        setFetched(true);
      }
    } catch {
      setErr('load-failed');
    } finally {
      setLoading(false);
    }
  }, [paymentId, fetched]);

  const handleToggle = useCallback(async () => {
    const next = !expanded;
    setExpanded(next);
    if (next) await fetchEvents();
  }, [expanded, fetchEvents]);

  const countLabel = count !== null ? ` (${count})` : '';

  return (
    // Super-admin gets the dashed-primary-border panel treatment; store_admin
    // gets a lighter treatment to stay visually subordinate to PaymentCard.
    <div
      className={`mt-3 rounded-md border p-3 ${
        isSuperAdmin
          ? 'border-dashed border-primary/40 bg-primary/5'
          : 'border-border bg-background'
      }`}
    >
      {/* Toggle button */}
      <button
        data-ui="row"
        type="button"
        onClick={handleToggle}
        className="flex min-h-11 w-full items-center gap-2 text-sm font-medium text-primary hover:opacity-80 transition-opacity cursor-pointer"
        aria-expanded={expanded}
      >
        <svg
          className={`h-3.5 w-3.5 shrink-0 transition-transform ${expanded ? 'rotate-90' : ''}`}
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          aria-hidden
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
        </svg>
        <span>
          {t('toggleLabel')}
          {countLabel}
          {isSuperAdmin && (
            <span className="ms-1.5 text-xs font-normal text-muted-foreground">
              {t('superAdminBadge')}
            </span>
          )}
        </span>
      </button>

      {/* Expanded content */}
      {expanded && (
        <div className="mt-4">
          {/* Loading spinner */}
          {loading && (
            <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
              <svg
                className="h-4 w-4 animate-spin"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                aria-hidden
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                />
              </svg>
              {t('loadingEvents')}
            </div>
          )}

          {/* Error state — non-breaking; order detail still usable */}
          {err && !loading && (
            <p className="py-2 text-xs text-destructive-ink">{t('couldNotLoadEvents')}</p>
          )}

          {/* Empty state */}
          {!loading && !err && events.length === 0 && (
            <div className="py-3 text-center">
              <p className="text-sm text-muted-foreground">{t('noEventsYet')}</p>
            </div>
          )}

          {/* Timeline list — newest first (API already returns newest first) */}
          {!loading && !err && events.length > 0 && (
            <ul className="space-y-0 pt-1" role="list">
              {events.map((event, idx) => (
                <EventRow
                  key={event.id}
                  event={event}
                  isLast={idx === events.length - 1}
                  isSuperAdmin={isSuperAdmin}
                />
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
