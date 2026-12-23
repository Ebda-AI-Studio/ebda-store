'use client';

import { useState } from 'react';
import type { Locale } from '../lib/site';

/**
 * Monthly / yearly switch for the plan cards (approved audit S6). It only flips `data-billing` on the pricing section; the cards render both prices
 * and CSS shows one, so the page is complete without JS (monthly) and nothing reflows on a switch. `saving` is the yearly discount in percent
 * (0 hides the badge).
 */
export function BillingToggle({ locale, saving }: { locale: Locale; saving: number }) {
  const [billing, setBilling] = useState<'month' | 'year'>('month');
  const t =
    locale === 'ar'
      ? { label: 'دورة الدفع', month: 'شهري', year: 'سنوي', save: `وفّر ${saving}%` }
      : { label: 'Billing period', month: 'Monthly', year: 'Yearly', save: `Save ${saving}%` };
  const pick = (b: 'month' | 'year') => {
    setBilling(b);
    document.getElementById('pricing')?.setAttribute('data-billing', b);
  };
  return (
    <div className="billing" role="radiogroup" aria-label={t.label}>
      {(['month', 'year'] as const).map(b => (
        <button
          key={b}
          type="button"
          role="radio"
          aria-checked={billing === b}
          onClick={() => pick(b)}
        >
          {t[b]}
          {b === 'year' && saving > 0 && (
            // a real space: without it the Arabic word joins the badge and loses its last letter's tail
            <>
              {' '}
              <span className="billing-save">{t.save}</span>
            </>
          )}
        </button>
      ))}
    </div>
  );
}
