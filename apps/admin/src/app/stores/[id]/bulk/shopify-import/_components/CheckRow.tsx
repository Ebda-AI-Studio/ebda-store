'use client';

import type { ReactNode } from 'react';

/** A checkbox whose whole row is the tap target (48 px high on this flow). */
export function CheckRow({
  id,
  checked,
  onChange,
  disabled,
  children,
}: {
  id: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <label htmlFor={id} className="flex min-h-[48px] cursor-pointer items-start gap-3 py-3 text-sm">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={e => onChange(e.target.checked)}
        className="mt-0.5 h-6 w-6 shrink-0 rounded-md border-border text-primary focus:ring-primary"
      />
      <span className="text-foreground">{children}</span>
    </label>
  );
}
