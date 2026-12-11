'use client';

import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/useT';
import { DataTable, type DataTableColumn } from '@/components/mobile/DataTable';
import { BRAND, brandUrl } from '@ebda/shared';
import { CHAT_SENT_EVENTS, type EventConfig, type WhatsAppStatus } from './types';

const CHAT_URL = brandUrl(BRAND.hosts.chat);

const chipBase = 'inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium';

// Event keys that have a translation entry in notifications.events.labels.
// Any event key outside this set falls back to the server-provided label.
const KNOWN_EVENT_KEYS = new Set([
  'order_confirmed',
  'payment_success',
  'payment_failed',
  'order_shipped',
  'order_delivered',
  'order_cancelled',
  'order_refunded',
]);

function translateEventLabel(eventKey: string, fallback: string, t: (k: string) => string): string {
  if (KNOWN_EVENT_KEYS.has(eventKey)) {
    return t(`labels.${eventKey}`);
  }
  return fallback;
}

interface EventConfigTableProps {
  events: EventConfig[];
  smsEnabled: boolean;
  pushEnabled: boolean;
  whatsapp: WhatsAppStatus;
  saving: boolean;
  onToggleEventChannel: (eventIndex: number, channel: 'sms' | 'push_notifications') => void;
  onSave: () => void;
}

/**
 * A 20 px checkbox with a 44 x 44 touch area: the span around it is the hit box (a tap on it toggles the box) and its side margin gives the extra width back,
 * so the 44 px height makes each row 44 px, which keeps neighbouring touch areas from overlapping.
 */
function TapBox({
  checked,
  onToggle,
  label,
}: {
  checked: boolean;
  onToggle: () => void;
  label: string;
}) {
  return (
    <span
      data-tap-box
      onClick={e => {
        if (e.target === e.currentTarget) onToggle();
      }}
      className="-mx-3 inline-flex h-11 w-11 cursor-pointer items-center justify-center"
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={onToggle}
        className="h-5 w-5 rounded-md border-input text-primary focus:ring-primary"
        aria-label={label}
      />
    </span>
  );
}

/**
 * Matrix of events x channels. A checkbox for each enabled channel controls
 * whether that event fires a notification on that channel. Event labels are
 * translated via notifications.events.<eventKey> when available, falling
 * back to the server-provided label.
 */
export function EventConfigTable({
  events,
  smsEnabled,
  pushEnabled,
  whatsapp,
  saving,
  onToggleEventChannel,
  onSave,
}: EventConfigTableProps) {
  const t = useT('notifications.events');
  const tShared = useT('notifications.shared');

  const columns: DataTableColumn<EventConfig>[] = [
    {
      header: t('columns.event'),
      primaryOnMobile: true,
      cell: ev => (
        // Event labels live in notifications.events.labels.<event>. All
        // DEFAULT_EVENTS keys are present; any server-added events fall
        // back gracefully via the catch-all translator behaviour.
        <span className="text-sm font-medium text-foreground">
          {translateEventLabel(ev.event, ev.label, t)}
        </span>
      ),
    },
    ...(smsEnabled
      ? [
          {
            header: tShared('channelNames.sms'),
            cell: (ev: EventConfig, idx: number) => (
              <TapBox
                checked={ev.sms}
                onToggle={() => onToggleEventChannel(idx, 'sms')}
                label={tShared('channelNames.sms')}
              />
            ),
          },
        ]
      : []),
    ...(pushEnabled
      ? [
          {
            header: tShared('channelNames.pushShort'),
            cell: (ev: EventConfig, idx: number) => (
              <TapBox
                checked={ev.push_notifications}
                onToggle={() => onToggleEventChannel(idx, 'push_notifications')}
                label={tShared('channelNames.pushShort')}
              />
            ),
          },
        ]
      : []),
    {
      header: t('whatsapp.header'),
      cell: (ev: EventConfig) => <WhatsAppCell eventKey={ev.event} status={whatsapp} />,
    },
  ];

  return (
    <div className="space-y-4">
      <div className="bg-card rounded-md border border-border overflow-hidden">
        <div className="px-6 py-4 border-b border-border">
          <h2
            data-setting-id="notifications.events"
            className="text-lg font-semibold text-foreground"
          >
            {t('title')}
          </h2>
          <p className="text-sm text-muted-foreground mt-0.5">{t('subtitle')}</p>
          <p data-testid="whatsapp-explainer" className="mt-2 text-sm text-muted-foreground">
            {t('whatsapp.explainer')}
          </p>
        </div>
      </div>

      <DataTable<EventConfig>
        ariaLabel={t('tableLabel')}
        columns={columns}
        rows={events}
        rowKey={ev => ev.event}
      />

      <div className="bg-card rounded-md border border-border px-6 py-4 flex justify-end">
        <Button
          onClick={onSave}
          disabled={saving}
          size="sm"
          className="max-sm:min-h-11 max-sm:px-4"
        >
          {saving && (
            <span className="animate-spin inline-block h-4 w-4 border-2 border-current border-t-transparent rounded-full" />
          )}
          {t('save')}
        </Button>
      </div>
    </div>
  );
}

/**
 * Read-only WhatsApp status for one event. There is deliberately no control here: the messages come from Ebda
 * Chat (Ruling NT1-A-DEFAULT), so the chip only says who sends it.
 */
function WhatsAppCell({ eventKey, status }: { eventKey: string; status: WhatsAppStatus }) {
  const t = useT('notifications.events.whatsapp');
  const link =
    'inline-flex min-h-11 items-center text-sm font-medium text-primary-ink underline underline-offset-2';
  if (status.kind === 'loading') {
    return <span className="text-sm text-muted-foreground">{t('loading')}</span>;
  }
  if (status.kind === 'error') {
    return (
      <span data-whatsapp-status="unknown" className={`${chipBase} bg-muted text-muted-ink`}>
        {t('unknown')}
      </span>
    );
  }
  if (!CHAT_SENT_EVENTS.has(eventKey)) {
    return (
      <span data-whatsapp-status="none" className={`${chipBase} bg-muted text-muted-ink`}>
        {t('none')}
      </span>
    );
  }
  if (!status.active) {
    return (
      <span className="flex flex-wrap items-center gap-2">
        <span
          data-whatsapp-status="not-connected"
          className={`${chipBase} bg-muted text-muted-ink`}
        >
          {t('notConnected')}
        </span>
        <a href={CHAT_URL} target="_blank" rel="noopener noreferrer" className={link}>
          {t('connect')}
        </a>
      </span>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span data-whatsapp-status="sent" className={`${chipBase} bg-success/10 text-success-ink`}>
        {t('sent')}
      </span>
      <a href={CHAT_URL} target="_blank" rel="noopener noreferrer" className={link}>
        {t('open')}
      </a>
    </span>
  );
}
