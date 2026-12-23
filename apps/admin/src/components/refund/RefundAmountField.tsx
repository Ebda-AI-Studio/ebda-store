'use client';

import { useId } from 'react';
import { DECIMAL_INPUT, minorToDecimalString, readRefundAmount } from '@ebda/shared';
import { FIELD_CLASSES } from '@/components/ui/tokens';
import { useT } from '@/i18n/useT';
import { currencyLabel } from '@/lib/format';

export { readRefundAmount };

/** REFUND-FIXES-1222 (1): the amount box of the two refund windows, filled with all that is left. */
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
  const t = useT('orders.detail.refundAmount');
  const id = useId();
  const { invalid } = readRefundAmount(text, cap);
  const mark = currencyLabel(currency);
  const limit = { amount: minorToDecimalString(cap), currency: mark };
  return (
    <div className="mt-4">
      <label htmlFor={id} className="mb-1 block text-sm font-medium text-foreground">
        {t('label', { currency: mark })}
      </label>
      <input
        id={id}
        data-testid="refund-amount"
        {...DECIMAL_INPUT}
        value={text ?? minorToDecimalString(cap)}
        onChange={e => onChange(e.target.value)}
        disabled={disabled}
        aria-invalid={invalid}
        className={FIELD_CLASSES}
      />
      <p
        role={invalid ? 'alert' : undefined}
        className={`mt-1 text-sm ${invalid ? 'text-destructive-ink' : 'text-muted-foreground'}`}
      >
        {invalid ? t('invalid', limit) : t('upTo', limit)}
      </p>
    </div>
  );
}
