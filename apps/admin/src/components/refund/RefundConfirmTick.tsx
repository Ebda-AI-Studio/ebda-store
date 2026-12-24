'use client';

/** REFUND-AMOUNT-CONFIRM-1223: the merchant ticks the very figure that is recorded. */
export function RefundConfirmTick({
  label,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label className="mt-3 flex min-h-12 cursor-pointer items-center gap-3 text-sm font-medium text-foreground">
      <input
        type="checkbox"
        data-testid="refund-confirm"
        className="h-5 w-5 shrink-0"
        checked={checked}
        onChange={e => onChange(e.target.checked)}
        disabled={disabled}
      />
      {label}
    </label>
  );
}
