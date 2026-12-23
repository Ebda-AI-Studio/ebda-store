'use client';

import { useEffect, useId, useState } from 'react';
import { DECIMAL_INPUT, REGION, minorToDecimalString, readRefundAmount } from '@ebda/shared';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiGet } from '@/lib/api';
import { formatMoney, fmt } from '@/lib/format';

/** «ج.م» for Egyptian money in Arabic in the refund windows; the code everywhere else. */
function currencyMark(currency: string, locale: string) {
  return locale === 'ar' && currency === REGION.currency ? REGION.currencySymbol.ar : currency;
}

/** `formatMoney` with that mark. */
export function refundMoney(minor: number, currency: string, locale: string) {
  return formatMoney(minor, currency).replace(currency, currencyMark(currency, locale));
}

export { readRefundAmount };

/** The order's one refundable balance, or null (not read: the window has no box and refunds in full as before). */
export function useRefundable(storeId: string, orderId: string, open: boolean) {
  const [refundable, setRefundable] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    setRefundable(null);
    if (!open) return;
    let live = true;
    setLoading(true);
    void Promise.resolve(
      apiGet<{ quote: { refundable: number } }>(
        `/api/v1/stores/${storeId}/orders/${orderId}/refund-quote`
      )
    )
      .then(res => {
        if (live) setRefundable(res?.data?.quote?.refundable ?? null);
      })
      .catch(() => undefined)
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [storeId, orderId, open]);
  return { refundable, loading };
}

export function RefundAmountField({
  cap,
  currency,
  text,
  onChange,
  disabled,
}: {
  cap: number;
  currency: string;
  text: string | null;
  onChange: (text: string) => void;
  disabled?: boolean;
}) {
  const { t, locale } = useLanguage();
  const ta = t.detail.actions;
  const id = useId();
  const { invalid } = readRefundAmount(text, cap);
  const limit = { amount: refundMoney(cap, currency, locale) };
  return (
    <div className="mt-4">
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-foreground">
        {fmt(ta.amountLabel, { currency: currencyMark(currency, locale) })}
      </label>
      <input
        id={id}
        data-testid="refund-amount"
        {...DECIMAL_INPUT}
        value={text ?? minorToDecimalString(cap)}
        onChange={e => onChange(e.target.value)}
        disabled={disabled}
        aria-invalid={invalid}
        className="h-11 w-full rounded-md border border-border bg-background px-3 text-base text-foreground"
      />
      <p
        role={invalid ? 'alert' : undefined}
        className={`mt-1 text-xs ${invalid ? 'text-destructive-ink' : 'text-muted-foreground'}`}
      >
        {fmt(invalid ? ta.amountInvalid : ta.amountUpTo, limit)}
      </p>
    </div>
  );
}
