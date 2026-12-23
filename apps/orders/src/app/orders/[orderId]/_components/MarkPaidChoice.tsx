'use client';

import { useState } from 'react';

export type HandPaymentMethod = 'cash' | 'instapay' | 'bank_transfer';

/**
 * An order with no payment row (typed in by the merchant): marking it paid books money, so the merchant says how it came in.
 * Nothing is chosen for them.
 */
export function MarkPaidChoice({
  labels,
  disabled,
  onConfirm,
  onCancel,
}: {
  labels: {
    howPaid: string;
    description: string;
    cash: string;
    instapay: string;
    bankTransfer: string;
    confirm: string;
    cancel: string;
  };
  disabled?: boolean;
  onConfirm: (method: HandPaymentMethod) => void;
  onCancel: () => void;
}) {
  const [method, setMethod] = useState<HandPaymentMethod | null>(null);
  const options: [HandPaymentMethod, string][] = [
    ['cash', labels.cash],
    ['instapay', labels.instapay],
    ['bank_transfer', labels.bankTransfer],
  ];
  return (
    <fieldset className="w-full rounded-xl border border-border bg-card p-3">
      <legend className="px-1 text-sm font-semibold text-foreground">{labels.howPaid}</legend>
      {options.map(([value, label]) => (
        <label key={value} className="flex min-h-11 items-center gap-3 text-sm text-foreground">
          <input
            type="radio"
            name="hand-payment-method"
            value={value}
            checked={method === value}
            onChange={() => setMethod(value)}
          />
          {label}
        </label>
      ))}
      <p className="mt-2 text-sm text-muted-foreground">{labels.description}</p>
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          onClick={() => method && onConfirm(method)}
          disabled={disabled || !method}
          className="h-11 flex-1 rounded-xl bg-success px-3 text-sm font-semibold text-success-foreground disabled:opacity-60"
        >
          {labels.confirm}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="h-11 flex-1 rounded-xl border border-border px-3 text-sm font-semibold text-foreground"
        >
          {labels.cancel}
        </button>
      </div>
    </fieldset>
  );
}
