'use client';

/**
 * Barcode Scan Page — /stores/[id]/stock/scan
 * Enterprise feature: inventory.barcode
 *
 * Three modes:
 *   Receive — scan barcode → enter qty → POST /inventory/receive
 *   Pick    — load order → scan items → track progress
 *   Count   — open/resume session → scan + count → close → reconcile
 *
 * Camera: native BarcodeDetector when it covers our formats (Chrome), else the lazy-loaded WASM ponyfill
 * (iOS Safari + home-screen PWA have no native detector) — see lib/barcode-scanner.ts.
 * Manual text input is always available.
 */

import { intlLocaleForUi } from '@/lib/format';
import { storeTimeZone } from '@/lib/store-time';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import { AdminLayout } from '@/components/AdminLayout';
import { DataTable } from '@/components/mobile/DataTable';
import { useT } from '@/i18n/useT';
import { useConfirm } from '@/hooks/useConfirm';
import { useFeatures } from '@/hooks/useFeatures';
import { useLocale } from 'next-intl';
import { VariantText, SignedNumber } from '@ebda/ui';
import { apiGet, apiPost } from '@/lib/api';
import {
  localizeVariantTitle,
  orderLineVariantTitle,
  searchQueryHeaders,
  withNumerals,
  formatSigned,
  readWhole,
  WHOLE_INPUT,
  resolveStoreTimeZone,
} from '@ebda/shared';
import { useCurrentStore } from '@/hooks/useCurrentStore';

import { Button } from '@/components/ui/Button';
import { FIELD_CLASSES } from '@/components/ui/tokens';
import { cameraScanAvailable, createScanDetector, type ScanDetector } from '@/lib/barcode-scanner';
// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

type Mode = 'receive' | 'pick' | 'count';

/**
 * The text for a failed scan request. A 403 FEATURE_DISABLED (`inventory.barcode` is not on this
 * store's plan) is a plan state, not a missing record, so it must not read "order/barcode not
 * found". Every error site on this page goes through here.
 */
function scanErrorText(
  t: (key: string) => string,
  error: { code: string } | null | undefined,
  fallbackKey: string
): string {
  return error?.code === 'FEATURE_DISABLED' ? t('featureNotOnPlan') : t(fallbackKey);
}

interface LookupResult {
  type: 'product' | 'variant';
  productId: string;
  variantId?: string;
  productName: string;
  productNameAr: string | null;
  variantTitle?: string | null;
  variantTitleAr?: string | null;
  barcode: string;
  sku: string | null;
  inventory: number;
  ambiguous: boolean;
}

interface ReceiveResult {
  productId: string;
  variantId?: string;
  previousInventory: number;
  newInventory: number;
  qtyReceived: number;
}

interface OrderItem {
  id: string;
  productId: string;
  variantId: string | null;
  productName: string;
  variantName: string | null;
  variantNameAr?: string | null;
  personalisation: string | null;
  quantity: number;
  pickedQty: number;
  pickedAt: string | null;
}

interface OrderPickProgress {
  orderId: string;
  orderNumber: string;
  status: string;
  fullyPicked: boolean;
  items: OrderItem[];
}

interface PickResult {
  orderItemId: string;
  productName: string;
  qtyOrdered: number;
  pickedQtyBefore: number;
  pickedQtyAfter: number;
  fullyPicked: boolean;
  orderFullyPicked: boolean;
}

interface CountLine {
  id: string;
  sessionId: string;
  productId: string;
  variantId: string | null;
  productName: string;
  productNameAr: string | null;
  variantTitle: string | null;
  variantTitleAr: string | null;
  countedQty: number;
  systemQty: number;
  variance: number;
  scannedAt: string;
}

interface CountSession {
  id: string;
  status: string;
  note: string | null;
  createdAt: string;
  closedAt: string | null;
  reconciledAt: string | null;
  adjustmentId: string | null;
  lines: CountLine[];
}

// ─────────────────────────────────────────────────────────────────────────────
// Hook: camera scanning is available whenever getUserMedia is (the decoder is polyfilled)
// ─────────────────────────────────────────────────────────────────────────────
function useBarcodeDetectorSupported(): boolean {
  const [supported, setSupported] = useState(false);
  useEffect(() => {
    setSupported(cameraScanAvailable());
  }, []);
  return supported;
}

// ─────────────────────────────────────────────────────────────────────────────
// Component: CameraScanner
// Renders a <video> element with getUserMedia + BarcodeDetector on each frame.
// ─────────────────────────────────────────────────────────────────────────────
interface CameraScannerProps {
  onDetected: (barcode: string) => void;
  onStop: () => void;
  onError?: (msg: string) => void;
}

function CameraScanner({ onDetected, onStop, onError }: CameraScannerProps) {
  const tCommon = useT('common');
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number>(0);
  const detectedRef = useRef(false);
  const t = useT('stock.scan');
  const [engineReady, setEngineReady] = useState(false);

  useEffect(() => {
    let active = true;
    let detector: ScanDetector | null = null;

    // The decoder (native or WASM ponyfill) loads in parallel with the camera permission prompt.
    createScanDetector()
      .then(d => {
        if (!active) return;
        detector = d.detector;
        setEngineReady(true);
      })
      .catch(() => {
        if (!active) return;
        onError?.('camera-engine');
        onStop();
      });

    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: 'environment' }, audio: false })
      .then(stream => {
        if (!active) {
          stream.getTracks().forEach(t => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {});
        }

        const scan = async () => {
          if (!active || detectedRef.current) return;
          if (detector && videoRef.current && videoRef.current.readyState >= 2) {
            try {
              const results = await detector.detect(videoRef.current);
              if (results.length > 0 && results[0].rawValue && !detectedRef.current) {
                detectedRef.current = true;
                onDetected(results[0].rawValue);
              }
            } catch {
              // Detection failed on this frame — continue
            }
          }
          if (active && !detectedRef.current) {
            rafRef.current = requestAnimationFrame(scan);
          }
        };
        rafRef.current = requestAnimationFrame(scan);
      })
      .catch(() => {
        // Camera access denied or unavailable — surface a visible message
        if (onError) {
          onError('camera-permission');
        }
        onStop();
      });

    return () => {
      active = false;
      cancelAnimationFrame(rafRef.current);
      streamRef.current?.getTracks().forEach(t => t.stop());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="relative w-full max-w-sm mx-auto rounded-md overflow-hidden border border-border bg-black aspect-[4/3]">
      <video ref={videoRef} className="w-full h-full object-cover" playsInline muted />
      {!engineReady && (
        <div
          role="status"
          className="absolute inset-x-0 bottom-0 bg-black/70 px-3 py-2 text-center text-xs text-white"
        >
          {t('cameraEngineLoading')}
        </div>
      )}
      {/* Viewfinder overlay */}
      <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
        <div className="w-52 h-32 border-2 border-white/70 rounded-lg" />
      </div>
      <Button
        type="button"
        onClick={onStop}
        aria-label={tCommon('close')}
        variant="ghost"
        size="sm"
        className="absolute top-2 end-2 min-w-[44px] justify-center"
      >
        ✕
      </Button>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Component: BarcodeInput
// Manual text input with optional camera scan button.
// ─────────────────────────────────────────────────────────────────────────────
interface BarcodeInputProps {
  value: string;
  onChange: (v: string) => void;
  onSubmit: (v: string) => void;
  placeholder: string;
  cameraSupported: boolean;
  onOpenCamera: () => void;
  disabled?: boolean;
  cameraError?: string | null;
  t: (key: string) => string;
}

function BarcodeInput({
  value,
  onChange,
  onSubmit,
  placeholder,
  cameraSupported,
  onOpenCamera,
  disabled,
  cameraError,
  t,
}: BarcodeInputProps) {
  return (
    <div className="space-y-1.5">
      <div className="flex gap-2 items-center">
        <input
          type="text"
          value={value}
          onChange={e => onChange(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && value.trim()) {
              e.preventDefault();
              onSubmit(value.trim());
            }
          }}
          placeholder={placeholder}
          className={`${FIELD_CLASSES} flex-1`}
          disabled={disabled}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          inputMode="text"
        />
        {cameraSupported && (
          <Button
            type="button"
            onClick={onOpenCamera}
            disabled={disabled}
            title={t('scanWithCamera')}
            variant="outline"
            className="min-w-[44px] justify-center text-muted-foreground"
          >
            <svg
              className="h-5 w-5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M4 8h3l2-3h6l2 3h3v11H4V8z" />
              <circle cx="12" cy="13" r="3.5" />
            </svg>
          </Button>
        )}
      </div>
      {!cameraSupported && (
        <p className="text-xs text-muted-foreground">{t('cameraNotSupported')}</p>
      )}
      {cameraError === 'camera-permission' && (
        <p className="text-xs text-destructive-ink">{t('cameraPermission')}</p>
      )}
      {cameraError === 'camera-engine' && (
        <p className="text-sm text-destructive-ink">{t('cameraEngineFailed')}</p>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Sub-component: ReceiveMode
// ─────────────────────────────────────────────────────────────────────────────
function ReceiveMode({ storeId }: { storeId: string }) {
  const t = useT('stock.scan');
  const isAr = useLocale() === 'ar';
  const cameraSupported = useBarcodeDetectorSupported();
  const [barcode, setBarcode] = useState('');
  // As typed: the field can be emptied. Snapping it back to 1 turned a typed "5" into 15.
  const [qtyText, setQtyText] = useState('1');
  const qtyRead = readWhole(qtyText);
  const qty = qtyRead.kind === 'ok' ? qtyRead.value : 0;
  const [lookup, setLookup] = useState<LookupResult | null>(null);
  const [lookupErr, setLookupErr] = useState<string | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<ReceiveResult | null>(null);
  const [submitErr, setSubmitErr] = useState<string | null>(null);

  const doLookup = useCallback(
    async (bc: string) => {
      setLookupErr(null);
      setLookup(null);
      setResult(null);
      setSubmitErr(null);
      const { data, error } = await apiGet<LookupResult>(
        `/api/v1/stores/${storeId}/inventory/lookup?barcode=${encodeURIComponent(bc)}`
      );
      if (error || !data) {
        setLookupErr(scanErrorText(t, error, 'barcodeNotFound'));
      } else {
        setLookup(data);
      }
    },
    [storeId, t]
  );

  const handleBarcodeSubmit = useCallback(
    (bc: string) => {
      setBarcode(bc);
      setCameraOpen(false);
      doLookup(bc);
    },
    [doLookup]
  );

  const handleReceive = async () => {
    if (!lookup || qty <= 0) return;
    setSubmitting(true);
    setSubmitErr(null);
    const { data, error } = await apiPost<ReceiveResult>(
      `/api/v1/stores/${storeId}/inventory/receive`,
      { barcode: lookup.barcode, qty }
    );
    setSubmitting(false);
    if (error || !data) {
      setSubmitErr(scanErrorText(t, error, 'receiving.errorGeneric'));
    } else {
      setResult(data);
      setLookup(null);
      setBarcode('');
      setQtyText('1');
    }
  };

  return (
    <div className="space-y-4">
      {cameraOpen ? (
        <CameraScanner
          onDetected={handleBarcodeSubmit}
          onStop={() => setCameraOpen(false)}
          onError={msg => {
            setCameraError(msg);
            setCameraOpen(false);
          }}
        />
      ) : (
        <BarcodeInput
          value={barcode}
          onChange={setBarcode}
          onSubmit={handleBarcodeSubmit}
          placeholder={t('barcodeInputPlaceholder')}
          cameraSupported={cameraSupported}
          onOpenCamera={() => {
            setCameraOpen(true);
            setCameraError(null);
            setBarcode('');
          }}
          cameraError={cameraError}
          t={t}
        />
      )}

      {lookupErr && (
        <div className="rounded-lg bg-destructive/10 border border-destructive/30 px-4 py-3 text-sm text-destructive-ink">
          {lookupErr}
        </div>
      )}

      {lookup && (
        <div className="rounded-md border border-border bg-card p-4 space-y-3">
          {lookup.ambiguous && <p className="text-xs text-warning-ink">{t('ambiguousWarning')}</p>}
          <div>
            <p className="font-semibold text-sm">{lookup.productName}</p>
            {lookup.variantTitle && (
              <p className="text-xs text-muted-foreground">
                <VariantText
                  title={localizeVariantTitle(lookup.variantTitle, lookup.variantTitleAr, isAr)!}
                />
              </p>
            )}
            <p className="text-xs text-muted-foreground mt-0.5">
              {lookup.sku ? t('skuLabel', { sku: lookup.sku }) : ''}
              {lookup.sku ? ' · ' : ''}
              {t('onHandLabel')} {lookup.inventory}
            </p>
          </div>
          <div className="flex items-center gap-3">
            <label className="text-sm font-medium min-w-[4rem]">{t('qtyLabel')}</label>
            <input
              {...WHOLE_INPUT}
              aria-label={t('qtyLabel')}
              value={qtyText}
              onChange={e => setQtyText(e.target.value)}
              className={`${FIELD_CLASSES} w-24`}
            />
          </div>
          {qtyText.trim() !== '' && qty < 1 && (
            <p className="text-sm text-destructive-ink">{t('wholeNumber', { min: 1 })}</p>
          )}
          <Button
            type="button"
            onClick={handleReceive}
            disabled={submitting || qty < 1}
            variant="default"
            className="w-full"
          >
            {submitting ? '…' : t('submitReceive')}
          </Button>
          {submitErr && <p className="text-xs text-destructive-ink">{submitErr}</p>}
        </div>
      )}

      {result && (
        <div className="rounded-md border border-success/30 bg-success/10 p-4 text-sm text-success-ink">
          {t('receiving.success', {
            qty: String(result.qtyReceived),
            name: '',
            newQty: String(result.newInventory),
          })}
          <p className="text-xs mt-1 text-success-ink">
            {result.previousInventory} → {result.newInventory}
          </p>
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Sub-component: PickMode
// ─────────────────────────────────────────────────────────────────────────────
function PickMode({ storeId }: { storeId: string }) {
  const t = useT('stock.scan');
  const locale = useLocale();
  const cameraSupported = useBarcodeDetectorSupported();
  const [orderInput, setOrderInput] = useState('');
  const [order, setOrder] = useState<OrderPickProgress | null>(null);
  const [orderErr, setOrderErr] = useState<string | null>(null);
  const [orderLoading, setOrderLoading] = useState(false);
  const [barcode, setBarcode] = useState('');
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [pickResult, setPickResult] = useState<PickResult | null>(null);
  const [pickErr, setPickErr] = useState<string | null>(null);
  // Mismatch warning: the scan was a real item but the wrong one for this order (or a surplus unit).
  const [pickWarn, setPickWarn] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);

  const loadOrder = async () => {
    if (!orderInput.trim()) return;
    setOrderLoading(true);
    setOrderErr(null);
    setOrder(null);
    setPickResult(null);
    // Look up by order number. The list's `search` is a contains-match (it
    // was ignored by the API outright, so this used to open the store's
    // NEWEST order whatever was typed) — take the exact order-number match.
    const wanted = orderInput.trim();
    const { data, error } = await apiGet<{
      orders: { id: string; orderNumber: string }[];
      meta: { total: number };
    }>(`/api/v1/stores/${storeId}/orders?limit=20`, searchQueryHeaders(wanted));
    const match = data?.orders?.find(o => o.orderNumber.toLowerCase() === wanted.toLowerCase());
    if (error || !match) {
      setOrderErr(scanErrorText(t, error, 'orderNotFound'));
      setOrderLoading(false);
      return;
    }
    const orderId = match.id;
    const { data: progress, error: progErr } = await apiGet<OrderPickProgress>(
      `/api/v1/stores/${storeId}/inventory/orders/${orderId}/pick-progress`
    );
    setOrderLoading(false);
    if (progErr || !progress) {
      setOrderErr(scanErrorText(t, progErr, 'orderNotFound'));
    } else {
      setOrder(progress);
    }
  };

  const handlePickScan = useCallback(
    async (bc: string) => {
      if (!order) return;
      setCameraOpen(false);
      setBarcode(bc);
      setPickErr(null);
      setPickWarn(null);
      setPickResult(null);
      setPicking(true);
      const { data, error } = await apiPost<PickResult>(
        `/api/v1/stores/${storeId}/inventory/orders/${order.orderId}/pick`,
        { barcode: bc, qty: 1 }
      );
      setPicking(false);
      if (error?.code === 'NOT_IN_ORDER' || error?.code === 'ALREADY_PICKED') {
        const d = error.details ?? {};
        const name = String((locale === 'ar' ? d.productNameAr : null) ?? d.productName ?? bc);
        setPickWarn(
          t(error.code === 'NOT_IN_ORDER' ? 'picking.notInOrder' : 'picking.alreadyPicked', {
            name,
          })
        );
        setBarcode('');
      } else if (error || !data) {
        setPickErr(scanErrorText(t, error, 'picking.itemNotFound'));
      } else {
        setPickResult(data);
        setBarcode('');
        // Refresh order progress
        const { data: progress } = await apiGet<OrderPickProgress>(
          `/api/v1/stores/${storeId}/inventory/orders/${order.orderId}/pick-progress`
        );
        if (progress) setOrder(progress);
      }
    },
    [order, storeId, t, locale]
  );

  return (
    <div className="space-y-4">
      {/* Order loader */}
      {!order && (
        <div className="space-y-2">
          <div className="flex gap-2">
            <input
              type="text"
              value={orderInput}
              onChange={e => setOrderInput(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && loadOrder()}
              placeholder={t('orderNumberPlaceholder')}
              className={`${FIELD_CLASSES} flex-1`}
              autoComplete="off"
            />
            <Button type="button" onClick={loadOrder} disabled={orderLoading} variant="default">
              {orderLoading ? '…' : t('loadOrder')}
            </Button>
          </div>
          {orderErr && <p className="text-sm text-destructive-ink">{orderErr}</p>}
        </div>
      )}

      {/* Order loaded — show items + barcode scanner */}
      {order && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <p className="font-semibold text-sm">{order.orderNumber}</p>
              <p className="text-xs text-muted-foreground capitalize">{order.status}</p>
            </div>
            <div className="flex items-center gap-2">
              {order.fullyPicked && (
                <span className="inline-block px-2 py-0.5 rounded-md text-xs font-medium bg-success/10 text-success-ink">
                  {t('picking.orderComplete')}
                </span>
              )}
              <Button
                type="button"
                onClick={() => {
                  setOrder(null);
                  setOrderInput('');
                  setPickResult(null);
                }}
                variant="link"
                size="sm"
                className="text-muted-foreground"
              >
                {t('pickChangeOrder')}
              </Button>
            </div>
          </div>

          {/* Item list */}
          <DataTable<OrderItem>
            ariaLabel={t('pickItemsTableLabel')}
            columns={[
              {
                header: t('colItem'),
                primaryOnMobile: true,
                cell: item => {
                  const done = item.pickedQty >= item.quantity;
                  return (
                    <div className={done ? 'opacity-60' : ''}>
                      <p className="font-medium">{item.productName}</p>
                      {orderLineVariantTitle(item, locale === 'ar') && (
                        <p className="text-xs text-muted-foreground">
                          <VariantText title={orderLineVariantTitle(item, locale === 'ar')!} />
                        </p>
                      )}
                      {item.personalisation && (
                        <p className="text-xs font-medium text-foreground">
                          ✎ <bdi>{item.personalisation}</bdi>
                        </p>
                      )}
                    </div>
                  );
                },
              },
              {
                header: t('colPicked'),
                alignEnd: true,
                className: 'w-20',
                cell: item => {
                  const done = item.pickedQty >= item.quantity;
                  return (
                    <span className={`font-mono text-xs ${done ? 'opacity-60' : ''}`}>
                      <span className={done ? 'text-success-ink font-semibold' : ''}>
                        <bdi dir="ltr">
                          {item.pickedQty}/{item.quantity}
                        </bdi>
                      </span>
                      {done && ' ✓'}
                    </span>
                  );
                },
              },
            ]}
            rows={order.items}
            rowKey={item => item.id}
          />

          {/* Barcode scanner */}
          {!order.fullyPicked && (
            <div className="space-y-3">
              {cameraOpen ? (
                <CameraScanner
                  onDetected={handlePickScan}
                  onStop={() => setCameraOpen(false)}
                  onError={msg => {
                    setCameraError(msg);
                    setCameraOpen(false);
                  }}
                />
              ) : (
                <BarcodeInput
                  value={barcode}
                  onChange={setBarcode}
                  onSubmit={handlePickScan}
                  placeholder={t('barcodeInputPlaceholder')}
                  cameraSupported={cameraSupported}
                  onOpenCamera={() => {
                    setCameraOpen(true);
                    setCameraError(null);
                    setBarcode('');
                  }}
                  disabled={picking}
                  cameraError={cameraError}
                  t={t}
                />
              )}

              {picking && <p className="text-xs text-muted-foreground">…</p>}

              {pickResult && (
                <div className="rounded-lg bg-success/10 border border-success/30 px-4 py-2 text-sm text-success-ink">
                  {t('picking.success', {
                    qty: String(pickResult.pickedQtyAfter - pickResult.pickedQtyBefore),
                    name: pickResult.productName,
                    picked: String(pickResult.pickedQtyAfter),
                    total: String(pickResult.qtyOrdered),
                  })}
                </div>
              )}
              {pickErr && <p className="text-sm text-destructive-ink">{pickErr}</p>}
              {pickWarn && (
                <p
                  role="alert"
                  data-testid="pick-mismatch-warning"
                  className="rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-2 text-sm font-medium text-destructive-ink"
                >
                  {pickWarn}
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Sub-component: CountMode
// ─────────────────────────────────────────────────────────────────────────────
function CountMode({ storeId }: { storeId: string }) {
  const t = useT('stock.scan');
  const isAr = useLocale() === 'ar';
  const tc = useT('common');
  const askConfirm = useConfirm();
  const cameraSupported = useBarcodeDetectorSupported();
  const [sessions, setSessions] = useState<
    | { id: string; status: string; note: string | null; lineCount: number; createdAt: string }[]
    | null
  >(null);
  // A list that did not load is not an empty one: say so, with Retry, instead of "no open count".
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [activeSession, setActiveSession] = useState<CountSession | null>(null);
  const [newNote, setNewNote] = useState('');
  const [sessionLoading, setSessionLoading] = useState(false);
  const [barcode, setBarcode] = useState('');
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [lookupResult, setLookupResult] = useState<LookupResult | null>(null);
  // As typed, so it can be emptied; an empty or unreadable field submits nothing (it used to submit 0).
  const [countText, setCountText] = useState('');
  const countRead = readWhole(countText);
  const countQty = countRead.kind === 'ok' ? countRead.value : null;
  const [lineErr, setLineErr] = useState<string | null>(null);
  const [submittingLine, setSubmittingLine] = useState(false);
  const [reconcileResult, setReconcileResult] = useState<{
    adjustmentId: string | null;
    linesReconciled: number;
  } | null>(null);
  const [reconciling, setReconciling] = useState(false);
  const [reconcileErr, setReconcileErr] = useState<string | null>(null);

  // Every count that still needs something: open (add lines) and closed (approve the differences). Asked by status, so a
  // long history of approved counts cannot push a waiting one off the list.
  const loadSessions = useCallback(async () => {
    const byStatus = (status: 'open' | 'closed') =>
      apiGet<
        { id: string; status: string; note: string | null; lineCount: number; createdAt: string }[]
      >(`/api/v1/stores/${storeId}/inventory/count-sessions?status=${status}`);
    setSessionsError(null);
    const [open, closed] = await Promise.all([byStatus('open'), byStatus('closed')]);
    const failed = open.error ?? closed.error;
    if (failed) setSessionsError(scanErrorText(t, failed, 'counting.loadFailed'));
    setSessions([...(open.data ?? []), ...(closed.data ?? [])]);
    // `t` stays out: a new translator on a re-render must not ask the lists again
  }, [storeId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (storeId) void loadSessions();
  }, [storeId, loadSessions]);

  // Declared after the list load, so the lists are the first requests this mode sends.
  const { store } = useCurrentStore(storeId);

  const loadSession = useCallback(
    async (sessionId: string) => {
      setSessionLoading(true);
      // a message from an earlier try must not sit under a count that has now opened
      setSessionsError(null);
      setLineErr(null);
      const { data, error } = await apiGet<CountSession>(
        `/api/v1/stores/${storeId}/inventory/count-sessions/${sessionId}`
      );
      setSessionLoading(false);
      if (data) return setActiveSession(data);
      // shown on whichever view is up: the list of counts, or the open count whose lines are now stale
      const message = scanErrorText(t, error, 'counting.loadFailed');
      setSessionsError(message);
      setLineErr(message);
    },
    [storeId, t]
  );

  const startSession = async () => {
    setSessionLoading(true);
    const { data } = await apiPost<{
      id: string;
      status: string;
      note: string | null;
      createdAt: string;
    }>(`/api/v1/stores/${storeId}/inventory/count-sessions`, { note: newNote || undefined });
    setSessionLoading(false);
    if (data) {
      await loadSession(data.id);
    }
  };

  const handleBarcodeForCount = useCallback(
    async (bc: string) => {
      setCameraOpen(false);
      setBarcode(bc);
      setLineErr(null);
      const { data, error } = await apiGet<LookupResult>(
        `/api/v1/stores/${storeId}/inventory/lookup?barcode=${encodeURIComponent(bc)}`
      );
      if (error || !data) {
        setLineErr(scanErrorText(t, error, 'barcodeNotFound'));
        setLookupResult(null);
      } else {
        setLookupResult(data);
        // Pre-fill with the system qty; a backorder (below zero) is not a count, so the field starts empty
        setCountText(data.inventory < 0 ? '' : String(data.inventory));
      }
    },
    [storeId, t]
  );

  const submitLine = async () => {
    if (!activeSession || !lookupResult || countQty === null) return;
    setSubmittingLine(true);
    setLineErr(null);
    const { data, error } = await apiPost<CountLine>(
      `/api/v1/stores/${storeId}/inventory/count-sessions/${activeSession.id}/lines`,
      {
        productId: lookupResult.productId,
        variantId: lookupResult.variantId,
        countedQty: countQty,
        // The stock the screen showed at the scan: units sold since are not in the count, so the server refuses the line.
        seenQty: lookupResult.inventory,
      }
    );
    setSubmittingLine(false);
    if (error?.code === 'STOCK_CHANGED') {
      // Show the live number and let the merchant count again: the typed count stays in the field.
      const live = (error.details as { current?: unknown } | undefined)?.current;
      if (typeof live === 'number') {
        setLookupResult({ ...lookupResult, inventory: live });
        setLineErr(t('counting.stockChanged', { current: String(live) }));
      } else {
        setLineErr(t('counting.stockChangedNoNumber'));
      }
    } else if (error || !data) {
      setLineErr(scanErrorText(t, error, 'counting.errorGeneric'));
    } else {
      // Refresh session
      await loadSession(activeSession.id);
      setBarcode('');
      setLookupResult(null);
      setCountText('');
    }
  };

  const closeSession = async () => {
    if (!activeSession) return;
    const ok = await askConfirm({
      object: t('counting.closeObject', { count: activeSession.lines.length }),
      consequence: t('counting.closeConsequence'),
      confirmLabel: t('counting.closeSession'),
      tone: 'default',
    });
    if (!ok) return;
    const { data } = await apiPost<{ id: string; status: string }>(
      `/api/v1/stores/${storeId}/inventory/count-sessions/${activeSession.id}/close`,
      {}
    );
    if (data) await loadSession(activeSession.id);
  };

  const reconcile = async () => {
    if (!activeSession) return;
    const changed = activeSession.lines.filter(l => l.variance !== 0);
    const netUnits = changed.reduce((sum, l) => sum + l.variance, 0);
    const ok = await askConfirm({
      object: t('counting.reconcileObject', {
        count: changed.length,
        units: formatSigned(netUnits, { plus: true }),
      }),
      // the DIFFERENCE found then is applied to today's stock, so an old count names its date
      consequence: t('counting.reconcileConsequence', {
        date: new Date(activeSession.createdAt).toLocaleDateString(
          intlLocaleForUi(),
          withNumerals({ timeZone: resolveStoreTimeZone(store?.timezone) })
        ),
      }),
      confirmLabel: t('counting.reconcileAction'),
    });
    if (!ok) return;
    setReconciling(true);
    setReconcileErr(null);
    const { data, error } = await apiPost<{
      adjustmentId: string | null;
      linesReconciled: number;
      zeroVarianceLines: number;
    }>(`/api/v1/stores/${storeId}/inventory/count-sessions/${activeSession.id}/reconcile`, {});
    setReconciling(false);
    if (error || !data) {
      setReconcileErr(scanErrorText(t, error, 'counting.errorGeneric'));
    } else {
      setReconcileResult(data);
      await loadSession(activeSession.id);
    }
  };

  if (!sessions) {
    return <p className="text-sm text-muted-foreground">{tc('loading')}</p>;
  }

  // No active session chosen yet
  if (!activeSession) {
    return (
      <div className="space-y-4">
        {sessionsError && (
          <div role="alert" className="space-y-2">
            <p className="text-sm text-destructive-ink">{sessionsError}</p>
            <Button type="button" variant="outline" onClick={() => void loadSessions()}>
              {tc('retry')}
            </Button>
          </div>
        )}
        {sessions.length > 0 && (
          <div className="space-y-2">
            <p className="text-sm font-medium">{t('counting.openSession')}</p>
            {sessions.map(s => (
              <button
                key={s.id}
                type="button"
                data-ui="tile"
                onClick={() => loadSession(s.id)}
                className="flex min-h-11 w-full flex-col items-start gap-0.5 rounded-md border border-input bg-card px-4 py-2 text-start text-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
              >
                <p className="text-sm font-medium">{s.note || t('countSession')}</p>
                <p className="text-xs text-muted-foreground">
                  {new Date(s.createdAt).toLocaleString(
                    intlLocaleForUi(),
                    withNumerals({ timeZone: storeTimeZone() })
                  )}{' '}
                  · {s.lineCount} {t('linesSuffix')}
                </p>
                {s.status === 'closed' && (
                  <p className="text-sm font-medium text-warning-ink">
                    {t('counting.awaitingApproval')}
                  </p>
                )}
              </button>
            ))}
            <div className="border-t border-border/40 pt-4" />
          </div>
        )}
        {sessions.length === 0 && !sessionsError && (
          <p className="text-sm text-muted-foreground">{t('counting.noOpenSession')}</p>
        )}
        <div className="space-y-2">
          <p className="text-sm font-medium">{t('counting.newSession')}</p>
          <input
            type="text"
            value={newNote}
            onChange={e => setNewNote(e.target.value)}
            placeholder={t('counting.sessionNote')}
            className={FIELD_CLASSES}
          />
          <Button
            type="button"
            onClick={startSession}
            disabled={sessionLoading}
            variant="default"
            className="w-full"
          >
            {sessionLoading ? '…' : t('counting.startSession')}
          </Button>
        </div>
      </div>
    );
  }

  const sessionDone = activeSession.status === 'reconciled';

  return (
    <div className="space-y-4">
      {/* Session header */}
      <div className="flex items-center justify-between rounded-md border border-border bg-card p-4">
        <div>
          <p className="text-sm font-medium">{activeSession.note || t('countSession')}</p>
          <p className="text-xs text-muted-foreground">
            {t('counting.sessionStatus', { status: activeSession.status })} ·{' '}
            {t('counting.linesCount', { count: String(activeSession.lines.length) })}
          </p>
        </div>
        <Button
          type="button"
          onClick={() => {
            setActiveSession(null);
            setReconcileResult(null);
            void loadSessions();
          }}
          variant="link"
          size="sm"
          className="text-muted-foreground"
        >
          {tc('close')}
        </Button>
      </div>

      {/* Scan input (only when open) */}
      {activeSession.status === 'open' && (
        <div className="space-y-3">
          {cameraOpen ? (
            <CameraScanner
              onDetected={handleBarcodeForCount}
              onStop={() => setCameraOpen(false)}
              onError={msg => {
                setCameraError(msg);
                setCameraOpen(false);
              }}
            />
          ) : (
            <BarcodeInput
              value={barcode}
              onChange={setBarcode}
              onSubmit={handleBarcodeForCount}
              placeholder={t('barcodeInputPlaceholder')}
              cameraSupported={cameraSupported}
              onOpenCamera={() => {
                setCameraOpen(true);
                setCameraError(null);
                setBarcode('');
              }}
              cameraError={cameraError}
              t={t}
            />
          )}

          {lineErr && <p className="text-sm text-destructive-ink">{lineErr}</p>}

          {lookupResult && (
            <div className="rounded-md border border-border bg-card p-4 space-y-3">
              <div>
                <p className="font-semibold text-sm">{lookupResult.productName}</p>
                {lookupResult.variantTitle && (
                  <p className="text-xs text-muted-foreground">
                    <VariantText
                      title={
                        localizeVariantTitle(
                          lookupResult.variantTitle,
                          lookupResult.variantTitleAr,
                          isAr
                        )!
                      }
                    />
                  </p>
                )}
                <p className="text-xs text-muted-foreground">
                  {t('systemQtyLabel')} {lookupResult.inventory}
                </p>
              </div>
              <div className="flex items-center gap-3">
                <label className="text-sm font-medium min-w-[5rem]">{t('counting.counted')}</label>
                <input
                  {...WHOLE_INPUT}
                  aria-label={t('counting.counted')}
                  value={countText}
                  onChange={e => setCountText(e.target.value)}
                  className={`${FIELD_CLASSES} w-24`}
                />
              </div>
              {countText.trim() !== '' && countQty === null && (
                <p className="text-sm text-destructive-ink">{t('wholeNumber', { min: 0 })}</p>
              )}
              <Button
                type="button"
                onClick={submitLine}
                disabled={submittingLine || countQty === null}
                variant="default"
                className="w-full"
              >
                {submittingLine ? '…' : t('counting.submitLine')}
              </Button>
            </div>
          )}
        </div>
      )}

      {/* Lines table */}
      {activeSession.lines.length > 0 && (
        <DataTable<CountLine>
          ariaLabel={t('countLinesTableLabel')}
          columns={[
            {
              header: t('colItem'),
              primaryOnMobile: true,
              cell: line => (
                <>
                  <p className="font-medium text-xs">{line.productName}</p>
                  {line.variantTitle && (
                    <p className="text-xs text-muted-foreground">
                      <VariantText
                        title={localizeVariantTitle(line.variantTitle, line.variantTitleAr, isAr)!}
                      />
                    </p>
                  )}
                </>
              ),
            },
            {
              header: t('counting.counted'),
              alignEnd: true,
              className: 'w-20',
              cell: line => <span className="font-mono text-xs">{line.countedQty}</span>,
            },
            {
              header: t('counting.system'),
              alignEnd: true,
              className: 'w-20',
              cell: line => <span className="font-mono text-xs">{line.systemQty}</span>,
            },
            {
              header: t('counting.variance'),
              alignEnd: true,
              className: 'w-20',
              cell: line => (
                <span
                  className={`font-mono text-xs font-semibold ${
                    line.variance > 0
                      ? 'text-success-ink'
                      : line.variance < 0
                        ? 'text-destructive-ink'
                        : 'text-muted-foreground'
                  }`}
                >
                  <SignedNumber value={line.variance} plus />
                </span>
              ),
            },
          ]}
          rows={activeSession.lines}
          rowKey={line => line.id}
        />
      )}

      {/* Actions */}
      {!sessionDone && (
        <div className="flex gap-3">
          {activeSession.status === 'open' && (
            <Button type="button" onClick={closeSession} variant="outline" className="flex-1">
              {t('counting.closeSession')}
            </Button>
          )}
          {activeSession.status === 'closed' && (
            <Button
              type="button"
              onClick={reconcile}
              disabled={reconciling}
              variant="default"
              className="flex-1"
            >
              {reconciling ? '…' : t('counting.reconcile')}
            </Button>
          )}
        </div>
      )}

      {reconcileErr && <p className="text-sm text-destructive-ink">{reconcileErr}</p>}

      {reconcileResult && (
        <div className="rounded-lg bg-success/10 border border-success/30 px-4 py-3 text-sm text-success-ink">
          {reconcileResult.adjustmentId
            ? t('counting.reconciled', { id: reconcileResult.adjustmentId.slice(0, 8) + '…' })
            : t('counting.noVariances')}
          <p className="text-xs mt-1 text-success-ink">
            {t('linesAdjusted', { count: reconcileResult.linesReconciled })}
          </p>
        </div>
      )}

      {sessionDone && (
        <div className="rounded-lg bg-muted/30 border border-border px-4 py-3 text-sm text-muted-foreground">
          {t('sessionReconciledOn', {
            date: activeSession.reconciledAt
              ? new Date(activeSession.reconciledAt).toLocaleString(
                  intlLocaleForUi(),
                  withNumerals({ timeZone: storeTimeZone() })
                )
              : '—',
          })}
          {activeSession.adjustmentId && (
            <p className="text-xs mt-1">
              {t('adjustmentLabel')} {activeSession.adjustmentId.slice(0, 8)}…
            </p>
          )}
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Main Page
// ─────────────────────────────────────────────────────────────────────────────

export default function BarcodeScanPage() {
  const params = useParams();
  const storeId = params?.id as string;
  const t = useT('stock.scan');
  const [mode, setMode] = useState<Mode>('receive');
  // Every inventory/* endpoint this page calls is requireFeature('inventory.barcode'): without it
  // the scanner would draw fully and never work (count mode's lists and "start session" fail
  // silently). Gate the whole page; scanErrorText stays as the backstop for a mid-session change.
  const { isEnabled, isLoading: featuresLoading } = useFeatures();
  const barcodeEnabled = isEnabled('inventory.barcode');

  const modes: { key: Mode; label: string }[] = [
    { key: 'receive', label: t('modeReceive') },
    { key: 'pick', label: t('modePick') },
    { key: 'count', label: t('modeCount') },
  ];

  return (
    <AdminLayout title={t('title')} subtitle={t('description')}>
      {featuresLoading ? (
        <div className="max-w-lg mx-auto space-y-3" data-testid="scan-features-skeleton">
          <div className="h-12 animate-pulse rounded-md bg-muted/40" />
          <div className="h-32 animate-pulse rounded-md bg-muted/30" />
        </div>
      ) : !barcodeEnabled ? (
        <div
          role="status"
          data-testid="scan-feature-off"
          className="max-w-lg mx-auto rounded-md border border-border bg-muted/20 p-5 text-sm leading-relaxed text-foreground"
        >
          {t('featureNotOnPlan')}
        </div>
      ) : (
        <div className="max-w-lg mx-auto space-y-5">
          {/* Mode selector */}
          <div className="flex rounded-md border border-border bg-muted/20 p-1 gap-1">
            {modes.map(m => (
              <Button
                key={m.key}
                type="button"
                onClick={() => setMode(m.key)}
                variant={mode === m.key ? 'soft' : 'ghost'}
                className="flex-1"
              >
                {m.label}
              </Button>
            ))}
          </div>

          {/* What this page does — bilingual explainer of the 3 modes */}
          <div className="rounded-md border border-border bg-muted/20 p-3 text-xs leading-relaxed text-muted-foreground space-y-1.5">
            <p className="font-semibold text-foreground">{t('helpTitle')}</p>
            <p>
              <span className="font-medium text-foreground">{t('modeReceive')}:</span>{' '}
              {t('helpReceive')}
            </p>
            <p>
              <span className="font-medium text-foreground">{t('modePick')}:</span> {t('helpPick')}
            </p>
            <p>
              <span className="font-medium text-foreground">{t('modeCount')}:</span>{' '}
              {t('helpCount')}
            </p>
            <p className="pt-1 border-t border-border/60">{t('helpCamera')}</p>
          </div>

          {/* Mode content */}
          {mode === 'receive' && <ReceiveMode storeId={storeId} />}
          {mode === 'pick' && <PickMode storeId={storeId} />}
          {mode === 'count' && <CountMode storeId={storeId} />}
        </div>
      )}
    </AdminLayout>
  );
}
