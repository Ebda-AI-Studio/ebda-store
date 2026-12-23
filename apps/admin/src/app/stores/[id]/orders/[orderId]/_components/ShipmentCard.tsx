'use client';

import { useCallback, useEffect, useState } from 'react';
import { storeTimeZone } from '@/lib/store-time';
import { Modal, useToast } from '@ebda/ui';
import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/useT';
import { useLocale } from 'next-intl';
import { shipmentRemarkLabel } from '@ebda/shared';
import { apiGet, apiPost } from '../../../../../../lib/api';
import { ConfirmActionModal } from '../../../../../../components/ConfirmActionModal';
import { OrderStatusBadge } from '../../../../../../components/OrderStatusBadge';
import { CourierHint } from './CourierHint';
import { formatMoney } from './format';
import { ShipmentPickupPanel } from './ShipmentPickupPanel';
import { FIELD_CLASSES } from '@/components/ui/tokens';

interface HistoryEntry {
  status: string;
  timestamp: string;
  location?: string;
  description?: string;
}

interface ShipmentRow {
  id: string;
  carrier: string;
  carrierName: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  status: string;
  codAmount: number;
  error: string | null;
  createAttempts: number;
  statusHistory: HistoryEntry[];
}

interface CarrierOption {
  code: string;
  name: string;
  capabilities: { label: boolean; polling: boolean; cod: boolean | 'unconfirmed' };
}

type CashView =
  | { ok: true; amount: number; why: string }
  | { ok: false; code: string; reason: string; message: string };

interface PlaceOption {
  id: string;
  name: string;
  nameAr?: string;
}
interface PlacesView {
  match: 'matched' | 'choose' | 'not_served';
  regions: PlaceOption[];
  regionId: string | null;
  areas: Array<PlaceOption & { likely: boolean }>;
  areaId: string | null;
}

interface ShipmentCardData {
  shipment: ShipmentRow | null;
  carriers: CarrierOption[];
  /** What the booking would ask the courier to collect, or why it would refuse (the booking's own rule). */
  cash: CashView | null;
  /** Paid after booking while the parcel is still moving. */
  cashWarning: { booked: number; now: number } | null;
  /** The booking claim is older than the server's claim lifetime. */
  claimStale?: boolean;
  codAmount: number;
  canBook: boolean;
  orderStatus: string | null;
}

/** Above this the card asks the merchant to check with the courier (piastres). */
const HIGH_CASH = 1_000_000;

const MANUAL_STATUSES = [
  'picked_up',
  'in_transit',
  'out_for_delivery',
  'delivered',
  'failed',
  'returned',
];

interface ShipmentCardProps {
  storeId: string;
  orderId: string;
  /** Re-fetch the order after the shipment changes (the order status moves with it). */
  onChanged: () => void;
  /** Customer Intelligence is on for this store: show the courier suggestion under the picker. */
  courierHints?: boolean;
}

/**
 * The order page's shipping card: create a shipment (a carrier from the store's settings, or the
 * manual carrier), print its label, refresh and read its tracking timeline, move a manual
 * shipment along, and cancel. A booking that failed shows its reason and a Retry; an InstaPay
 * order waiting for confirmation shows why it cannot be shipped yet.
 */
export function ShipmentCard({ storeId, orderId, onChanged, courierHints }: ShipmentCardProps) {
  const t = useT('orders.detail.shipment');
  const tStatus = useT('shipping.carriers.shipments');
  const locale = useLocale();
  const { success: toastSuccess, error: toastError } = useToast();

  const [data, setData] = useState<ShipmentCardData | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [carrier, setCarrier] = useState('');
  const [manualName, setManualName] = useState('');
  const [manualTracking, setManualTracking] = useState('');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [forceCancel, setForceCancel] = useState(false);
  // Manual shipment moved to "returned" (return to origin): ask whether the items go back in stock.
  const [confirmReturn, setConfirmReturn] = useState(false);
  const [restock, setRestock] = useState(true);

  const base = `/api/v1/stores/${storeId}`;

  // Why the card could not load (AUTO-BOOK-DEFAULT-1): shown as a sentence, never a vanished card.
  const [loadError, setLoadError] = useState<'forbidden' | 'failed' | null>(null);

  const load = useCallback(async () => {
    const { data: d, error } = await apiGet<ShipmentCardData>(`${base}/orders/${orderId}/shipment`);
    if (d) {
      setLoadError(null);
      setData(d);
      setCarrier(prev => prev || d.shipment?.carrier || d.carriers[0]?.code || 'manual');
    } else if (error) {
      setLoadError(error.status === 403 ? 'forbidden' : 'failed');
    }
  }, [base, orderId]);

  useEffect(() => {
    void load();
  }, [load]);

  // The courier's own areas, when it is not certain where the address is (Bosta). Only the courier's list is offered.
  const [places, setPlaces] = useState<PlacesView | null>(null);
  const [placesState, setPlacesState] = useState<'idle' | 'loading' | 'failed'>('idle');
  const [regionId, setRegionId] = useState('');
  const [areaId, setAreaId] = useState('');
  // A claim the server calls dead (older than its claim lifetime): the card offers the way on; the booking asks the courier first.
  const claimStuck = !!data?.claimStale;
  const bookable = !!data && (!data.shipment || data.shipment.status !== 'creating' || claimStuck);
  const placesFor = bookable && carrier && carrier !== 'manual' ? carrier : '';
  const loadPlaces = useCallback(
    async (code: string, region?: string) => {
      setPlacesState('loading');
      const q = `carrier=${encodeURIComponent(code)}${region ? `&regionId=${encodeURIComponent(region)}` : ''}`;
      const { data: res, error } = await apiGet<{ places: PlacesView | null }>(
        `${base}/orders/${orderId}/shipment/places?${q}`
      );
      if (error) {
        setPlaces(null);
        setPlacesState('failed');
        return;
      }
      setPlaces(res?.places ?? null);
      if (res?.places) setRegionId(res.places.regionId ?? region ?? '');
      setPlacesState('idle');
    },
    [base, orderId]
  );
  useEffect(() => {
    setPlaces(null);
    setRegionId('');
    setAreaId('');
    if (placesFor) void loadPlaces(placesFor);
  }, [placesFor, loadPlaces]);

  if (!data) {
    if (!loadError) return null;
    return (
      <section
        className="rounded-md border bg-card p-4 shadow-sm"
        data-testid="shipment-card-unavailable"
      >
        <h3 className="font-semibold text-foreground">{t('title')}</h3>
        <p role="status" className="mt-1 text-sm text-muted-foreground">
          {loadError === 'forbidden' ? t('teamOnly') : t('loadFailed')}
        </p>
      </section>
    );
  }
  const { shipment, carriers, canBook, orderStatus } = data;
  const failed = shipment?.status === 'creation_failed';
  const active =
    !!shipment && !failed && shipment.status !== 'cancelled' && shipment.status !== 'creating';
  const current = carriers.find(c => c.code === shipment?.carrier);
  const carrierName = carriers.find(c => c.code === carrier)?.name ?? carrier;
  const fmtTime = (iso: string) =>
    new Date(iso).toLocaleString(locale, {
      dateStyle: 'medium',
      timeStyle: 'short',
      numberingSystem: 'latn',
      timeZone: storeTimeZone(),
    });

  const run = async (
    key: string,
    fn: () => Promise<{ error?: { message?: string } | null }>,
    ok?: string
  ) => {
    setBusy(key);
    try {
      const { error } = await fn();
      if (error) toastError(t('errorTitle'), error.message || t('failed'));
      else {
        if (ok) toastSuccess(ok, '');
        await load();
        onChanged();
      }
    } catch {
      toastError(t('errorTitle'), t('failed'));
    } finally {
      setBusy(null);
    }
  };

  // The server's refusals that have a plain sentence of their own here (both languages).
  const plainError = (error?: { message?: string; code?: string } | null) => {
    switch (error?.code) {
      case 'CASH_UNCLEAR':
        return t('cashRefused');
      case 'COD_CHANGED':
        return t('cashChanged');
      case 'ALREADY_PAID':
      case 'ORDER_NOT_PAYABLE':
      case 'PAYMENT_WAITING':
      case 'PAYMENT_TAKEN':
      case 'NOTHING_OWED':
      case 'COD_NOT_AVAILABLE':
      case 'GOLD_PREPAID_ONLY':
        return t(`cashSetError.${error.code}`);
      case 'PARCEL_MAY_EXIST':
        return t('parcelMayExist');
      case 'PARCEL_LOOKUP_FAILED':
        return t('parcelLookupFailed');
      case 'NOT_SERVED':
        return t('place.notServed', {
          carrier: carriers.find(c => c.code === carrier)?.name ?? '',
        });
      default:
        return error?.message || t('failed');
    }
  };

  // The merchant says the courier collects the cash (a phone order). The server works out the amount; nothing is sent.
  const setCash = () =>
    run(
      'cash',
      async () => {
        const res = await apiPost(`${base}/orders/${orderId}/cash-on-delivery`, {});
        if (res.error)
          return {
            error: { message: plainError(res.error as { message?: string; code?: string }) },
          };
        return res;
      },
      t('cashSetDone')
    );

  const create = (code: string) =>
    run(
      'create',
      async () => {
        const res = await apiPost(`${base}/orders/${orderId}/ship`, {
          carrier: code,
          ...(code === 'manual'
            ? { manual: { carrierName: manualName.trim(), trackingNumber: manualTracking.trim() } }
            : {
                // the cash the merchant saw: a changed amount is refused by the server (409)
                expectedCod: data.cash?.ok ? data.cash.amount : 0,
                ...(regionId && areaId ? { place: { regionId, areaId } } : {}),
              }),
        });
        if (res.error) {
          const message = plainError(res.error as { message?: string; code?: string });
          if ((res.error as { code?: string }).code === 'COD_CHANGED') await load();
          return { error: { message } };
        }
        return res;
      },
      t('created')
    );

  const printLabel = async () => {
    if (!shipment) return;
    setBusy('label');
    try {
      const { data: res, error } = await apiGet<{ label: { url?: string; pdfBase64?: string } }>(
        `${base}/shipments/${shipment.id}/label`
      );
      if (error || !res) {
        toastError(t('errorTitle'), error?.message || t('failed'));
        return;
      }
      if (res.label.url) {
        window.open(res.label.url, '_blank', 'noopener');
      } else if (res.label.pdfBase64) {
        const bytes = Uint8Array.from(atob(res.label.pdfBase64), c => c.charCodeAt(0));
        const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
        window.open(url, '_blank', 'noopener');
      }
    } finally {
      setBusy(null);
    }
  };

  const cancel = async (force: boolean) => {
    setBusy('cancel');
    try {
      const { error } = await apiPost(`${base}/orders/${orderId}/ship/cancel`, { force });
      if (error) {
        // the carrier already has the parcel: offer to stop tracking it here anyway
        if (
          ['SHIPMENT_NOT_CANCELLABLE', 'CARRIER_CANCEL_FAILED'].includes(
            (error as { code?: string }).code ?? ''
          )
        ) {
          setConfirmCancel(false);
          setForceCancel(true);
        } else toastError(t('errorTitle'), error.message || t('failed'));
      } else {
        setConfirmCancel(false);
        setForceCancel(false);
        toastSuccess(t('cancelled'), '');
        await load();
        onChanged();
      }
    } finally {
      setBusy(null);
    }
  };

  const blockedReason =
    orderStatus === 'awaiting_payment_confirmation'
      ? t('blocked.instapay')
      : !canBook
        ? t('blocked.status')
        : null;

  return (
    <section
      className="rounded-lg border border-border bg-card p-5"
      aria-labelledby="shipment-card-title"
    >
      <h2
        id="shipment-card-title"
        className="text-sm font-medium text-muted-foreground uppercase tracking-wide mb-4"
      >
        {t('title')}
      </h2>

      {active && shipment && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div>
              <p className="text-sm font-medium text-foreground">
                {shipment.carrier === 'manual'
                  ? shipment.carrierName
                  : (current?.name ?? shipment.carrier)}
              </p>
              <p className="text-sm text-muted-foreground font-mono">
                {shipment.trackingUrl ? (
                  <a
                    href={shipment.trackingUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-primary hover:underline"
                  >
                    {shipment.trackingNumber}
                  </a>
                ) : (
                  shipment.trackingNumber
                )}
              </p>
            </div>
            <OrderStatusBadge status={shipment.status} family="shipment" />
          </div>

          {shipment.codAmount > 0 && (
            <p className="text-sm text-foreground">
              {t('cod', { amount: formatMoney(shipment.codAmount) })}
            </p>
          )}
          {data.cashWarning && (
            <p
              className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive-ink"
              data-testid="shipment-cash-warning"
            >
              {t('cashWarning', {
                booked: formatMoney(data.cashWarning.booked),
                now: formatMoney(data.cashWarning.now),
              })}
            </p>
          )}
          {shipment.error && <p className="text-sm text-destructive-ink">{shipment.error}</p>}

          <div className="flex flex-wrap gap-2">
            {current?.capabilities.label && (
              <Button
                type="button"
                onClick={printLabel}
                disabled={busy !== null}
                variant="secondary"
                size="sm"
              >
                {t('printLabel')}
              </Button>
            )}
            {current?.capabilities.polling && (
              <Button
                type="button"
                onClick={() =>
                  run('track', () => apiPost(`${base}/shipments/${shipment.id}/track`))
                }
                disabled={busy !== null}
                variant="secondary"
                size="sm"
              >
                {t('refresh')}
              </Button>
            )}
            {!['delivered', 'returned'].includes(shipment.status) && (
              <Button
                type="button"
                onClick={() => setConfirmCancel(true)}
                disabled={busy !== null}
                variant="outline"
                size="sm"
                className="text-destructive-ink"
              >
                {t('cancel')}
              </Button>
            )}
          </div>

          {shipment.carrier === 'manual' &&
            !['delivered', 'returned'].includes(shipment.status) && (
              <label className="flex items-center gap-2 text-sm">
                <span className="text-muted-foreground">{t('moveTo')}</span>
                <select
                  defaultValue=""
                  disabled={busy !== null}
                  onChange={e => {
                    const status = e.target.value;
                    if (status === 'returned') {
                      // Cancels the order and frees the stock: confirm first.
                      e.target.value = '';
                      setRestock(true);
                      setConfirmReturn(true);
                    } else if (status) {
                      void run('status', () =>
                        apiPost(`${base}/shipments/${shipment.id}/status`, { status })
                      );
                    }
                  }}
                  className={FIELD_CLASSES}
                >
                  <option value="">{t('chooseStatus')}</option>
                  {MANUAL_STATUSES.map(s => (
                    <option key={s} value={s}>
                      {tStatus(`statuses.${s}`)}
                    </option>
                  ))}
                </select>
              </label>
            )}

          {shipment.carrier !== 'manual' && (
            <ShipmentPickupPanel
              storeId={storeId}
              shipmentId={shipment.id}
              carrierName={current?.name ?? shipment.carrier}
            />
          )}

          <div>
            <h3 className="text-sm font-medium text-muted-foreground uppercase tracking-wide mb-2">
              {t('timeline')}
            </h3>
            {shipment.statusHistory.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('timelineEmpty')}</p>
            ) : (
              <ol className="space-y-2 border-s border-border ps-4">
                {[...shipment.statusHistory].reverse().map((h, i) => (
                  <li key={`${h.timestamp}-${h.status}-${i}`} className="text-sm">
                    <span className="font-medium text-foreground">
                      {tStatus(`statuses.${h.status}`)}
                    </span>
                    <span className="text-muted-foreground"> · {fmtTime(h.timestamp)}</span>
                    {(h.location || h.description) && (
                      <p className="text-xs text-muted-foreground">
                        {[
                          h.location,
                          h.description
                            ? shipmentRemarkLabel(h.description, locale === 'ar' ? 'ar' : 'en')
                            : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
      )}

      {!active && (
        <div className="space-y-3">
          {failed && shipment && (
            <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-3">
              <p className="text-sm font-medium text-destructive-ink">{t('failedTitle')}</p>
              <p className="text-sm text-foreground mt-1">{shipment.error}</p>
              <p className="text-xs text-muted-foreground mt-1">
                {t('failedHint', { attempts: shipment.createAttempts })}
              </p>
            </div>
          )}
          {shipment?.status === 'creating' && (
            <p className="text-sm text-muted-foreground">
              {claimStuck ? t('stuck') : t('creating')}
            </p>
          )}
          {shipment?.status === 'cancelled' && (
            <p className="text-sm text-muted-foreground">{t('wasCancelled')}</p>
          )}

          {blockedReason ? (
            <p className="text-sm text-muted-foreground">{blockedReason}</p>
          ) : shipment?.status === 'creating' && !claimStuck ? null : (
            <>
              {carrier !== 'manual' && data.cash && (
                <div className="space-y-1" data-testid="shipment-cash">
                  {data.cash.ok ? (
                    <>
                      <p className="text-sm text-foreground">
                        {data.cash.amount > 0
                          ? t('codWillCollect', { amount: formatMoney(data.cash.amount) })
                          : t('cashZero')}
                      </p>
                      {data.cash.amount > HIGH_CASH && (
                        <p className="text-sm text-muted-foreground">{t('cashHigh')}</p>
                      )}
                    </>
                  ) : (
                    <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-3">
                      <p className="text-sm text-destructive-ink">
                        {t(`cashReason.${data.cash.reason}`)}
                      </p>
                      <p className="text-sm text-foreground mt-1">{t('cashRefused')}</p>
                      {data.cash.reason === 'no_cod_row' && (
                        <div className="mt-3 space-y-2" data-testid="shipment-cash-set">
                          <p className="text-sm text-muted-foreground">{t('cashSetHint')}</p>
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => void setCash()}
                            disabled={busy !== null}
                            isLoading={busy === 'cash'}
                          >
                            {t('cashSet')}
                          </Button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
              {carrier !== 'manual' && placesState === 'failed' && (
                <p className="text-sm text-muted-foreground">
                  {t('place.failed', { carrier: carrierName })}
                </p>
              )}
              {carrier !== 'manual' && places?.match === 'not_served' && (
                <p className="text-sm text-destructive-ink">
                  {t('place.notServed', { carrier: carrierName })}
                </p>
              )}
              {carrier !== 'manual' && places?.match === 'choose' && (
                <fieldset className="space-y-2" data-testid="shipment-place">
                  <legend className="text-sm text-muted-foreground">
                    {t('place.unsure', { carrier: carrierName })}
                  </legend>
                  <select
                    aria-label={t('place.governorate')}
                    value={regionId}
                    onChange={e => {
                      setRegionId(e.target.value);
                      setAreaId('');
                      if (e.target.value) void loadPlaces(carrier, e.target.value);
                    }}
                    className={FIELD_CLASSES}
                  >
                    <option value="">{t('place.governorate')}</option>
                    {places.regions.map(r => (
                      <option key={r.id} value={r.id}>
                        {locale === 'ar' && r.nameAr ? r.nameAr : r.name}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label={t('place.area')}
                    value={areaId}
                    disabled={!regionId || placesState === 'loading'}
                    onChange={e => setAreaId(e.target.value)}
                    className={FIELD_CLASSES}
                  >
                    <option value="">
                      {placesState === 'loading' ? t('place.loading') : t('place.area')}
                    </option>
                    {places.areas.some(a => a.likely) && (
                      <optgroup label={t('place.likely')}>
                        {places.areas
                          .filter(a => a.likely)
                          .map(a => (
                            <option key={a.id} value={a.id}>
                              {locale === 'ar' && a.nameAr ? a.nameAr : a.name}
                            </option>
                          ))}
                      </optgroup>
                    )}
                    <optgroup label={t('place.others')}>
                      {places.areas
                        .filter(a => !a.likely)
                        .map(a => (
                          <option key={a.id} value={a.id}>
                            {locale === 'ar' && a.nameAr ? a.nameAr : a.name}
                          </option>
                        ))}
                    </optgroup>
                  </select>
                </fieldset>
              )}
              <label className="block text-sm">
                <span className="text-muted-foreground">{t('carrier')}</span>
                <select
                  value={carrier}
                  onChange={e => setCarrier(e.target.value)}
                  className={`${FIELD_CLASSES} mt-1`}
                >
                  {carriers.map(c => (
                    <option key={c.code} value={c.code}>
                      {c.code === 'manual' ? t('manualOption') : c.name}
                    </option>
                  ))}
                </select>
              </label>
              {courierHints && (
                <CourierHint
                  storeId={storeId}
                  orderId={orderId}
                  carriers={carriers.filter(c => c.code !== 'manual').map(c => c.code)}
                  names={Object.fromEntries(carriers.map(c => [c.code, c.name]))}
                />
              )}
              {carrier === 'manual' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <input
                    type="text"
                    value={manualName}
                    onChange={e => setManualName(e.target.value)}
                    placeholder={t('manualName')}
                    aria-label={t('manualName')}
                    className={FIELD_CLASSES}
                  />
                  <input
                    type="text"
                    value={manualTracking}
                    onChange={e => setManualTracking(e.target.value)}
                    placeholder={t('manualTracking')}
                    aria-label={t('manualTracking')}
                    className={FIELD_CLASSES}
                  />
                </div>
              )}
              <Button
                type="button"
                onClick={() => create(carrier)}
                disabled={
                  busy !== null ||
                  !carrier ||
                  (carrier === 'manual' && (!manualName.trim() || !manualTracking.trim())) ||
                  (carrier !== 'manual' &&
                    (!data.cash?.ok ||
                      places?.match === 'not_served' ||
                      (places?.match === 'choose' && !(regionId && areaId))))
                }
                variant="default"
              >
                {failed ? t('retry') : t('create')}
              </Button>
            </>
          )}
        </div>
      )}

      <Modal
        isOpen={confirmReturn}
        onClose={() => setConfirmReturn(false)}
        title={t('confirmReturnTitle')}
        size="sm"
      >
        <p className="text-sm text-muted-foreground">{t('confirmReturnDescription')}</p>
        <label className="mt-4 flex items-center gap-2 text-sm text-foreground">
          <input
            type="checkbox"
            checked={restock}
            onChange={e => setRestock(e.target.checked)}
            className="h-5 w-5"
          />
          {t('restockLabel')}
        </label>
        <div className="mt-6 flex justify-end gap-3">
          <Button
            variant="outline"
            onClick={() => setConfirmReturn(false)}
            disabled={busy !== null}
          >
            {t('keep')}
          </Button>
          <Button
            variant="destructive"
            disabled={busy !== null}
            isLoading={busy === 'status'}
            onClick={async () => {
              if (!shipment) return;
              await run('status', () =>
                apiPost(`${base}/shipments/${shipment.id}/status`, { status: 'returned', restock })
              );
              setConfirmReturn(false);
            }}
          >
            {t('confirmReturn')}
          </Button>
        </div>
      </Modal>
      <ConfirmActionModal
        open={confirmCancel}
        title={t('confirmCancelTitle')}
        description={t('confirmCancelDescription')}
        confirmLabel={t('cancel')}
        cancelLabel={t('keep')}
        variant="destructive"
        isLoading={busy === 'cancel'}
        onConfirm={() => void cancel(false)}
        onClose={() => setConfirmCancel(false)}
      />
      <ConfirmActionModal
        open={forceCancel}
        title={t('forceCancelTitle')}
        description={t('forceCancelDescription')}
        confirmLabel={t('forceCancel')}
        cancelLabel={t('keep')}
        variant="destructive"
        isLoading={busy === 'cancel'}
        onConfirm={() => void cancel(true)}
        onClose={() => setForceCancel(false)}
      />
    </section>
  );
}
