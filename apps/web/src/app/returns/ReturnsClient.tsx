'use client';

import { signedText } from '@/lib/bidi';
import { useState, useEffect } from 'react';
import Link from '../../components/StoreLink';
import { Button, Select } from '@ebda/ui';
import { CmsPageContent, ShopChrome } from '../../components';
import { useStoreContact, useStore, useStoreUrl } from '../../contexts/StoreContext';
import { useLanguage } from '../../contexts/LanguageContext';
import { useAuth } from '../../contexts/AuthContext';
import { api, type Order } from '../../lib/api';
import { AccountLoadError, loadFailure, type LoadFailure } from '../account/AccountLoadError';
import { orderLineName } from '../../lib/order-line-name';
import { groupOrderLinesForDisplay } from '@ebda/shared';
import { returnPolicyCopy, returnPolicyKind } from '../../lib/return-policy-text';
import { useNumerals } from '../../hooks/useNumerals';
import GuestReturnForm from './GuestReturnForm';
import { FINAL_RETURN_REFUSALS, isUnanswered } from './return-refusals';

const RETURN_REASONS = [
  {
    value: 'defective',
    label: 'Item is defective or damaged',
    labelAr: 'المنتج معيب أو تالف',
  },
  {
    value: 'wrong_item',
    label: 'Wrong item received',
    labelAr: 'وصلني منتج غلط',
  },
  {
    value: 'not_as_described',
    label: 'Not as described',
    labelAr: 'لا يطابق الوصف',
  },
  {
    value: 'changed_mind',
    label: 'Changed my mind',
    labelAr: 'غيرت رأيي',
  },
  { value: 'other', label: 'Other', labelAr: 'أخرى' },
] as const;

type ReturnReason = (typeof RETURN_REASONS)[number]['value'];

/** A thousand orders: enough for any shopper, and an end to the loop whatever the server answers. */
const MAX_ORDER_PAGES = 20;

function ReturnRequestForm({ storeId }: { storeId: string }) {
  const storeUrl = useStoreUrl();
  const { t, language } = useLanguage();
  // AuthContext owns the "who is this?" question. This form used to ask `/auth/me` a second time
  // on its own: a second red 401 in a guest's console, and a customer whose 30-minute access token
  // had lapsed was shown the signed-out state, because a raw fetch never refreshes.
  const { isAuthenticated: isLoggedIn } = useAuth();
  const [orders, setOrders] = useState<Order[]>([]);
  const [isLoadingOrders, setIsLoadingOrders] = useState(false);
  const [selectedOrderId, setSelectedOrderId] = useState('');
  const [selectedItemIds, setSelectedItemIds] = useState<Set<string>>(new Set());
  // Bundle boxes are selected as ONE unit — this holds `bundleGroupId`s,
  // never individual component `orderItemId`s. The route accepts
  // `bundleGroupIds: string[]` (Task 7) precisely so a box never has to be
  // expressed as its components.
  const [selectedBundleGroupIds, setSelectedBundleGroupIds] = useState<Set<string>>(new Set());
  const [reason, setReason] = useState<ReturnReason | ''>('');
  const [notes, setNotes] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitResult, setSubmitResult] = useState<{
    type: 'success' | 'error';
    text: string;
    returnNumber?: string;
  } | null>(null);

  const [loadError, setLoadError] = useState<LoadFailure | null>(null);
  const [reads, setReads] = useState(0);

  useEffect(() => {
    if (!isLoggedIn) return;
    let cancelled = false;
    setIsLoadingOrders(true);
    setLoadError(null);

    (async () => {
      // Every page: the delivered order to return may be older than the newest few.
      const all: Order[] = [];
      for (let page = 1; ; page += 1) {
        const result = await api.getOrders({ page, limit: 50 });
        if (cancelled) return;
        if (!result.success || !result.data) {
          setLoadError(loadFailure(result.error?.code));
          return;
        }
        all.push(...result.data.orders);
        if (page >= (result.data.meta?.totalPages ?? 1) || page >= MAX_ORDER_PAGES) break;
      }
      // Only delivered orders are eligible for returns — matches the API's
      // ReturnService.create guard (order status must be exactly
      // 'delivered'). 'completed' is not a valid OrderStatus, so it never
      // matched and only made the eligibility look broader than it is.
      setOrders(all.filter(o => o.status === 'delivered'));
    })()
      .catch(() => {
        if (!cancelled) setLoadError('offline');
      })
      .finally(() => {
        if (!cancelled) setIsLoadingOrders(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isLoggedIn, reads]);

  const selectedOrder = orders.find(o => o.id === selectedOrderId);
  // Collapses every component line of a bundle box into ONE selectable
  // row (see groupOrderLinesForDisplay) — a customer ticks the box, never
  // one of its components. Non-bundle lines pass through unchanged and
  // stay individually selectable exactly as before.
  const displayRows = selectedOrder ? groupOrderLinesForDisplay(selectedOrder.items) : [];

  function toggleItem(itemId: string) {
    setSelectedItemIds(prev => {
      const next = new Set(prev);
      if (next.has(itemId)) {
        next.delete(itemId);
      } else {
        next.add(itemId);
      }
      return next;
    });
  }

  function toggleBundleGroup(bundleGroupId: string) {
    setSelectedBundleGroupIds(prev => {
      const next = new Set(prev);
      if (next.has(bundleGroupId)) {
        next.delete(bundleGroupId);
      } else {
        next.add(bundleGroupId);
      }
      return next;
    });
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitResult(null);

    if (!selectedOrderId) {
      setSubmitResult({
        type: 'error',
        text: t('Please select an order.', 'اختار طلب.'),
      });
      return;
    }
    if (selectedItemIds.size === 0 && selectedBundleGroupIds.size === 0) {
      setSubmitResult({
        type: 'error',
        text: t(
          'Please select at least one item to return.',
          'اختار حاجة واحدة على الأقل ترجّعها.'
        ),
      });
      return;
    }
    // Build the full item objects the API's createReturnSchema requires
    // (orderItemId + productId + productName + quantity) from the selected
    // order's line items. Sending only { orderItemId } — as this form used to —
    // fails Zod validation server-side, so the request never created a return.
    // `selectedItemIds` only ever holds NON-bundle order item ids — a
    // bundle box's components are never offered as individually tickable
    // (see the "Select Items to Return" block below) — so the
    // `!it.bundleGroupId` filter here is defensive, not load-bearing.
    const items = (selectedOrder?.items ?? [])
      .filter(it => selectedItemIds.has(it.id) && !it.bundleGroupId)
      .map(it => ({
        orderItemId: it.id,
        productId: it.productId,
        productName: it.product?.name ?? '',
        quantity: it.quantity,
      }));
    // One id per BOX — selecting a bundle box submits its bundleGroupId,
    // never the component orderItemIds inside it (the route refuses those
    // with `bundle_returns_are_atomic` — see return.service.ts).
    const bundleGroupIds = Array.from(selectedBundleGroupIds);

    if (items.length === 0 && bundleGroupIds.length === 0) {
      setSubmitResult({
        type: 'error',
        text: t(
          'Please select at least one item to return.',
          'اختار حاجة واحدة على الأقل ترجّعها.'
        ),
      });
      return;
    }

    setIsSubmitting(true);
    try {
      // Must go through the ApiClient, not a raw fetch: this is a state-changing
      // request on a non-/public/ path, so csrfProtection requires X-Session-ID
      // + X-CSRF-Token. A raw fetch 403s CSRF_MISSING_SESSION on every merchant
      // custom domain (the platform origin is exempt, so it looks fine there).
      // `items`/`bundleGroupIds` are only included when non-empty — the
      // route's Zod schema has `.min(1)` on a PRESENT `bundleGroupIds`, so
      // sending `[]` (rather than omitting the key) would 400 a return
      // that is entirely bundle boxes.
      const json = await api.post<{ return?: { returnNumber?: string } }>(
        `/stores/${storeId}/returns`,
        {
          orderId: selectedOrderId,
          type: 'return',
          ...(items.length > 0 ? { items } : {}),
          ...(bundleGroupIds.length > 0 ? { bundleGroupIds } : {}),
          reason,
          customerNotes: notes.trim() || undefined,
        }
      );

      if (json.success) {
        const returnNumber = json.data?.return?.returnNumber;
        setSubmitResult({
          type: 'success',
          text: t('Your return request has been submitted successfully.', 'طلب الإرجاع اتبعت.'),
          returnNumber,
        });
        // Reset form
        setSelectedOrderId('');
        setSelectedItemIds(new Set());
        setSelectedBundleGroupIds(new Set());
        setReason('');
        setNotes('');
      } else {
        // The ApiClient turns transport failures into a result rather than a
        // throw, so keep the localized connection copy for those codes.
        const transportFailure = isUnanswered(json.error?.code);
        // A merchant is completing another return on this order right now.
        const orderBusy = json.error?.code === 'RETURN_ORDER_BUSY';
        // Outside the store's published return window (or returns switched off).
        const windowClosed = json.error?.code === 'RETURN_WINDOW_CLOSED';
        setSubmitResult({
          type: 'error',
          text: windowClosed
            ? t(
                'The return period for this order has ended, so a return can no longer be requested online. Please contact the store.',
                'مدة الإرجاع للطلب ده خلصت ومبقاش ينفع تقدّم طلب إرجاع أونلاين. كلّم المتجر.'
              )
            : orderBusy
              ? t(
                  'Another return on this order is being processed. Please try again in a moment.',
                  'في إرجاع تاني للطلب ده بيتجهز دلوقتي. جرّب تاني بعد شوية.'
                )
              : transportFailure
                ? t(
                    'We could not confirm that your return request arrived. Check your connection and try again.',
                    'معرفناش نتأكد إن طلب الإرجاع وصل. اتأكد من اتصالك وجرّب تاني.'
                  )
                : // The server's own words are English and written for developers: never shown.
                  json.error?.code === 'INVALID_QUANTITY'
                  ? t(
                      'One of these items may already have a return request. Contact the store.',
                      'ممكن يكون فيه طلب إرجاع لمنتج من اللي اخترتهم قبل كده. كلّم المتجر.'
                    )
                  : FINAL_RETURN_REFUSALS.includes(json.error?.code ?? '')
                    ? t(
                        'This order is not eligible for a return request.',
                        'الطلب ده مينفعش يتقدم له طلب إرجاع.'
                      )
                    : t(
                        'Failed to submit return request. Please try again.',
                        'طلب الإرجاع متبعتش. جرّب تاني.'
                      ),
        });
      }
    } catch {
      setSubmitResult({
        type: 'error',
        text: t(
          'We could not confirm that your return request arrived. Check your connection and try again.',
          'معرفناش نتأكد إن طلب الإرجاع وصل. اتأكد من اتصالك وجرّب تاني.'
        ),
      });
    } finally {
      setIsSubmitting(false);
    }
  }

  if (!isLoggedIn) {
    return (
      <section className="rounded-xl border bg-card p-6 shadow-sm">
        <h2 className="text-xl font-semibold text-foreground">
          {t('Request a Return', 'طلب إرجاع')}
        </h2>
        <p className="mt-3 text-muted-foreground">
          <Link
            href={`${storeUrl('/auth/login')}?redirect=${encodeURIComponent('/returns')}`}
            className="font-medium text-primary hover:underline"
          >
            {t('Log in', 'تسجيل الدخول')}
          </Link>{' '}
          {t(
            'to submit a return request for one of your orders.',
            'عشان تقدّم طلب إرجاع لطلب من طلباتك.'
          )}
        </p>
        <GuestReturnForm />
      </section>
    );
  }

  if (submitResult?.type === 'success') {
    return (
      <section className="rounded-xl border bg-card p-8 shadow-sm text-center">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-success/20">
          <svg
            className="h-7 w-7 text-success-ink"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
          >
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
        </div>
        <h2 className="mt-4 text-xl font-semibold text-foreground">
          {t('Return Request Submitted', 'طلب الإرجاع اتبعت')}
        </h2>
        <p className="mt-2 text-muted-foreground">{submitResult.text}</p>
        {submitResult.returnNumber && (
          <p className="mt-2 text-sm text-muted-foreground">
            {t('Return number:', 'رقم الإرجاع:')}{' '}
            <span className="font-mono font-semibold text-foreground">
              #{submitResult.returnNumber}
            </span>
          </p>
        )}
        <p className="mt-4 text-sm text-muted-foreground">
          {t(
            'The shop will review your request and contact you.',
            'المحل هيراجع طلبك ويتواصل معاك.'
          )}
        </p>
        <button
          onClick={() => setSubmitResult(null)}
          className="mt-6 text-sm font-medium text-primary hover:underline"
        >
          {t('Submit another return', 'تقديم إرجاع آخر')}
        </button>
      </section>
    );
  }

  return (
    <section className="rounded-xl border bg-card p-6 shadow-sm">
      <h2 className="text-xl font-semibold text-foreground">
        {t('Request a Return', 'طلب إرجاع')}
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {t(
          'Fill out the form below to start a return for a delivered order.',
          'املا الفورم اللي تحت عشان تبدأ ترجّع طلب وصلك.'
        )}
      </p>

      {submitResult?.type === 'error' && (
        <div className="mt-4 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive-ink">
          {submitResult.text}
        </div>
      )}

      <form onSubmit={handleSubmit} className="mt-6 space-y-5">
        <div>
          <label htmlFor="return-order" className="block text-sm font-medium text-foreground mb-1">
            {t('Select Order', 'اختر الطلب')} <span className="text-destructive-ink">*</span>
          </label>
          {isLoadingOrders ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <div className="h-4 w-4 animate-spin rounded-full border-2 border-primary border-t-transparent" />
              {t('Loading your orders...', 'بنحمّل طلباتك...')}
            </div>
          ) : (
            <Select
              id="return-order"
              value={selectedOrderId}
              onChange={e => {
                setSelectedOrderId(e.target.value);
                setSelectedItemIds(new Set());
                setSelectedBundleGroupIds(new Set());
              }}
              required
              options={[
                {
                  value: '',
                  label: t('-- Select an order --', '-- اختر طلباً --'),
                },
                ...orders.map(order => {
                  // Collapse to display rows first — a box's own component
                  // count must not inflate "(+N more)" past what the
                  // customer actually bought (e.g. one 3-component bundle
                  // must read as one line, not "+2 more").
                  const rows = groupOrderLinesForDisplay(order.items);
                  const first = rows[0];
                  const firstName =
                    first?.kind === 'bundle'
                      ? (language === 'ar' && first.nameAr) || first.name
                      : first && orderLineName(first.item, language);
                  return {
                    value: order.id,
                    label: `#${order.orderNumber}${
                      firstName
                        ? ` — ${firstName}${rows.length > 1 ? ` (${t(`${signedText('+', rows.length - 1)} more`, `${signedText('+', rows.length - 1)} أخرى`)})` : ''}`
                        : ''
                    }`,
                  };
                }),
              ]}
              className="w-full rounded-lg border border-input px-3 py-2.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
            />
          )}
          {loadError && (
            <AccountLoadError failure={loadError} onRetry={() => setReads(n => n + 1)} />
          )}
          {!isLoadingOrders && !loadError && orders.length === 0 && (
            <p className="mt-1 text-sm text-muted-foreground">
              {t(
                'No eligible orders found. Only delivered orders can be returned.',
                'ملقيناش طلبات ينفع ترجّعها. ينفع ترجّع الطلبات اللي اتسلّمت بس.'
              )}
            </p>
          )}
        </div>

        {selectedOrder && displayRows.length > 0 && (
          <div>
            <p className="block text-sm font-medium text-foreground mb-2">
              {t('Select Items to Return', 'اختر العناصر للإرجاع')}{' '}
              <span className="text-destructive-ink">*</span>
            </p>
            <div className="space-y-2">
              {displayRows.map(row =>
                row.kind === 'bundle' ? (
                  // A bundle box is ONE selectable unit — ticking it submits
                  // its bundleGroupId, never the component orderItemIds
                  // inside it. Individual components of a box are never
                  // offered here (see `groupOrderLinesForDisplay`).
                  <label
                    key={row.key}
                    className="flex items-center gap-3 rounded-lg border border-input px-4 py-3 cursor-pointer hover:bg-muted"
                  >
                    <input
                      type="checkbox"
                      checked={selectedBundleGroupIds.has(row.bundleGroupId)}
                      onChange={() => toggleBundleGroup(row.bundleGroupId)}
                      className="h-6 w-6 rounded border-input text-primary focus:ring-primary"
                    />
                    <span className="flex-1 text-sm text-foreground">
                      {(language === 'ar' && row.nameAr) || row.name}
                      <span className="ms-2 inline-flex items-center rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
                        {t('Whole box', 'الصندوق كاملاً')}
                      </span>
                    </span>
                  </label>
                ) : (
                  <label
                    key={row.key}
                    className="flex items-center gap-3 rounded-lg border border-input px-4 py-3 cursor-pointer hover:bg-muted"
                  >
                    <input
                      type="checkbox"
                      checked={selectedItemIds.has(row.item.id)}
                      onChange={() => toggleItem(row.item.id)}
                      className="h-6 w-6 rounded border-input text-primary focus:ring-primary"
                    />
                    <span className="flex-1 text-sm text-foreground">
                      {orderLineName(row.item, language) || `Item #${row.item.id.slice(0, 8)}`}
                    </span>
                    <span className="text-sm text-muted-foreground">
                      {t('Qty', 'الكمية')}: {row.item.quantity}
                    </span>
                  </label>
                )
              )}
            </div>
            {displayRows.some(row => row.kind === 'bundle') && (
              <p className="mt-2 text-xs text-muted-foreground">
                {t(
                  "A bundle box is returned as a whole — its components can't be selected individually.",
                  'الصندوق بيرجع كله — مينفعش تختار مكوناته لوحدها.'
                )}
              </p>
            )}
          </div>
        )}

        <div>
          <Select
            id="return-reason"
            label={t('Reason for Return (optional)', 'سبب الإرجاع (اختياري)')}
            value={reason}
            onChange={e => setReason(e.target.value as ReturnReason)}
            options={[
              {
                value: '',
                label: t('-- Select a reason --', '-- اختر سبباً --'),
              },
              ...RETURN_REASONS.map(r => ({ value: r.value, label: t(r.label, r.labelAr) })),
            ]}
            className="w-full rounded-lg border border-input px-3 py-2.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
          />
        </div>

        <div>
          <label htmlFor="return-notes" className="block text-sm font-medium text-foreground mb-1">
            {t('Additional Notes (optional)', 'ملاحظات إضافية (اختياري)')}
          </label>
          <textarea
            id="return-notes"
            rows={4}
            value={notes}
            onChange={e => setNotes(e.target.value)}
            placeholder={t('Describe the issue in more detail...', 'اوصف المشكلة بتفاصيل أكتر...')}
            className="w-full rounded-lg border border-input px-3 py-2.5 text-base text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary resize-none sm:text-sm"
          />
        </div>

        <div className="pt-2">
          <Button type="submit" isLoading={isSubmitting}>
            {t('Submit Return Request', 'تقديم طلب الإرجاع')}
          </Button>
        </div>
      </form>
    </section>
  );
}

/**
 * The request form (only where the shop takes returns) and the help line. Shown under the standard blocks and under the
 * shop's own text alike: the return window in the shipping settings alone decides whether a request can be started.
 */
function ReturnsTail() {
  const { email } = useStoreContact();
  const { store } = useStore();
  const storeUrl = useStoreUrl();
  const { t } = useLanguage();
  const kind = returnPolicyKind(store.returnWindowDays);
  return (
    <>
      {/* Return Request Form */}
      {store.id && store.id !== 'demo' && kind !== 'none' && (
        <div className="mt-8">
          <ReturnRequestForm storeId={store.id} />
        </div>
      )}

      <div className="mt-8 text-center">
        <p className="text-muted-foreground">
          {kind === 'none'
            ? t(
                'An item arrived damaged, faulty or not as described?',
                'وصلك منتج تالف أو معيب أو غير مطابق للوصف؟'
              )
            : t('Need help with a return?', 'محتاج مساعدة في الإرجاع؟')}{' '}
          {kind === 'none' && email && (
            <>
              <a href={`mailto:${email}`} className="text-primary hover:underline">
                {email}
              </a>{' '}
              {t('or', 'أو')}{' '}
            </>
          )}
          <Link href={storeUrl('/contact')} className="text-primary hover:underline">
            {kind === 'none'
              ? t('Contact the store', 'تواصل مع المتجر')
              : t('Contact the shop', 'تواصل مع المحل')}
          </Link>
        </p>
      </div>
    </>
  );
}

/** The page: the shop's own returns text when it wrote one (Catalog > Pages), the standard blocks otherwise. */
export default function ReturnsClient() {
  return (
    <ShopChrome>
      <CmsPageContent
        slug="returns"
        defaultTitle={{ en: 'Returns and exchanges', ar: 'الإرجاع والاستبدال' }}
        fallback={() => <StandardReturns />}
        after={
          <div className="mx-auto w-full max-w-3xl px-4 pb-12 sm:px-6 lg:px-8">
            <ReturnsTail />
          </div>
        }
      />
    </ShopChrome>
  );
}

function StandardReturns() {
  const { store } = useStore();
  const { t, language } = useLanguage();
  // Days in the store's digits, the same as the PDP trust line (review M8).
  const { localize } = useNumerals();
  const policy = returnPolicyCopy(store.returnWindowDays, language, localize);
  const kind = returnPolicyKind(store.returnWindowDays);
  // No window declared by the merchant: the default shows only the statutory right (CPL 181/2018 Art 17) and none of
  // the merchant-style conditions (packaging, receipt, shipping), which apply only to a policy the merchant set.
  const declared = kind !== 'undeclared';
  // Only a window the shop set earns the easy-returns line, the eligibility, the steps and the money blocks: 0 days
  // promises returns the shop does not take, and an undeclared window promises a process the shop did not choose.
  const hasWindow = kind === 'window';
  // legal-register:start - the statutory returns statement stays formal (Ruling FU46-Y02b)
  const statutoryBody = t(
    'Under the Egyptian Consumer Protection Law (No. 181 of 2018) you can return or exchange an item within 14 days of receiving it, without giving a reason. This does not apply to items that cannot be returned by their nature or packaging, perishable goods, items you have altered, custom-made items, and books, newspapers or software.',
    'وفقاً لقانون حماية المستهلك المصري (رقم 181 لسنة 2018) يحق لك إرجاع المنتج أو استبداله خلال 14 يوماً من استلامه دون إبداء سبب. ولا ينطبق ذلك على المنتجات التي لا يمكن إرجاعها بطبيعتها أو بسبب عبوتها، والسلع سريعة التلف، والمنتجات التي غيّرتها، والمنتجات المصنوعة حسب الطلب، والكتب والصحف والبرامج.'
  );
  // legal-register:end
  return (
    <>
      <div className="mx-auto w-full max-w-3xl flex-1 px-4 py-12 sm:px-6 lg:px-8">
        <div className="text-center">
          <h1 className="text-3xl font-bold text-foreground">
            {t('Returns & Refunds', 'المرتجعات واسترداد الأموال')}
          </h1>
          {/* Register row 3532: no "hassle-free" tagline. The shop chose a window, not that returns are easy, and the page itself
              says what the customer pays and brings. */}
        </div>

        <div className="mt-12 space-y-8">
          {/* legal-register:start — the returns-policy body stays formal (Ruling FU46-Y02b) */}
          <section className="rounded-xl border bg-card p-6 shadow-sm">
            <div className="flex items-center gap-3">
              {kind !== 'none' && (
                <div className="flex h-10 w-10 items-center justify-center rounded-full bg-success/20">
                  <svg
                    className="h-5 w-5 text-success-ink"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M5 13l4 4L19 7"
                    />
                  </svg>
                </div>
              )}
              <h2 className="text-xl font-semibold text-foreground">{policy.title}</h2>
            </div>
            <p className="mt-4 text-muted-foreground">{declared ? policy.body : statutoryBody}</p>
          </section>

          {/* RETURNS-DEFAULT-1221: the page states only what the shop set (the window above). The packaging, tags, receipt and
              original-shipping lines were never settings, so they are not shown; one neutral line says how to start. */}
          {hasWindow && (
            <div className="space-y-2 text-center text-muted-foreground">
              <p data-testid="returns-contact-line">
                {t(
                  'Send a return request below; the shop will contact you',
                  'ابعت طلب الإرجاع من هنا والمحل هيتواصل معاك'
                )}
              </p>
              {/* How the product works (a COD order has no card to refund), not a promise the shop made (row 3500, #1595). */}
              <p data-testid="returns-cod-line">
                {t(
                  'Online payments are normally refunded to the original payment method. For cash on delivery the shop chooses how you get your money back (cash, bank transfer or store credit)',
                  'الدفع أونلاين بيرجع غالباً على نفس وسيلة الدفع. ولو الطلب كاش عند الاستلام، المتجر هو اللي بيحدد إزاي فلوسك بترجعلك (كاش أو تحويل بنكي أو رصيد في المتجر)'
                )}
              </p>
            </div>
          )}

          {/* legal-register:end */}
        </div>

        <ReturnsTail />
      </div>
    </>
  );
}
