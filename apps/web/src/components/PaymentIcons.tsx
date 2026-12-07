'use client';

import {
  PAYMENT_METHOD_MARKS,
  paymentMarkAsset,
  resolvePaymentMethodCode,
  type PaymentMethodCode,
} from '@ebda/shared';
import { useLanguage } from '../contexts/LanguageContext';

/**
 * STOREFRONT-PAYMENT-LOGOS-1 (replaces IA-03): a shopper recognises payment METHODS by their real
 * marks, so a method that has an official file in the repo shows it unaltered; one that has not
 * keeps a lettered tile. Nothing is drawn or imitated, and gateways (Paymob, Kashier, Geidea) are
 * never shown as a way to pay. Every mark sits on the SAME neutral white plate, 32 px high, so
 * logos with their own colours read on light and dark looks and on any merchant colour, and the
 * row is equally tall whether it holds files or lettered tiles. A merchant's own `provider.logo`
 * still wins (PaymentStep). The registry lives in packages/shared (payment-marks.ts).
 */
const PLATE =
  'inline-flex h-8 min-w-12 shrink-0 items-center justify-center gap-1.5 rounded-[var(--radius)] border px-2';
// The plate is the same white on every look by ruling (a coloured logo must read on any ground), so it is
// deliberately outside the look tokens that the purchase-path colour guard enforces for everything else.
const PLATE_STYLE = {
  backgroundColor: '#ffffff',
  color: '#171717',
  borderColor: 'rgb(0 0 0 / 0.1)',
};

/** Intrinsic size of each served file, so the browser reserves the box before it loads (no layout shift). */
const FILE_SIZE: Record<string, [number, number]> = {
  '/payment-marks/fawry.webp': [260, 64],
  '/payment-marks/instapay.webp': [102, 64],
};
const MARK_HEIGHT = 20;

function CardGlyph() {
  return (
    <svg
      className="h-4 w-4 shrink-0"
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      aria-hidden="true"
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={2}
        d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z"
      />
    </svg>
  );
}

function CashGlyph() {
  return (
    <svg
      className="h-4 w-4 shrink-0"
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      aria-hidden="true"
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={2}
        d="M17 9V7a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2m2 4h10a2 2 0 002-2v-6a2 2 0 00-2-2H9a2 2 0 00-2 2v6a2 2 0 002 2zm7-5a2 2 0 11-4 0 2 2 0 014 0z"
      />
    </svg>
  );
}

/**
 * One payment method mark. `id` is a checkout option id (`paymob:meeza`, `kashier`, `cod`) or a
 * config method code. `labelled` adds the short method word beside a pictogram (card, cash) for
 * rows that have no text of their own; `decorative` hides it from assistive tech when the row
 * already names the method.
 */
export function PaymentMark({
  id,
  labelled = false,
  decorative = false,
}: {
  id: string;
  labelled?: boolean;
  decorative?: boolean;
}) {
  const { t } = useLanguage();
  const code: PaymentMethodCode | null = resolvePaymentMethodCode(id);
  if (!code) return <DefaultPaymentMark decorative={decorative} />;
  const mark = PAYMENT_METHOD_MARKS[code];
  const name = t(mark.name, mark.nameAr);
  const a11y = decorative
    ? ({ 'aria-hidden': true } as const)
    : ({ role: 'img', 'aria-label': name } as const);
  const file = paymentMarkAsset(code);
  if (file) {
    const [w, h] = FILE_SIZE[file] ?? [MARK_HEIGHT * 4, MARK_HEIGHT];
    return (
      <span className={PLATE} style={PLATE_STYLE} {...a11y}>
        {/* A plain img: the file is a small static asset served from this host (no loader, no CSP change). */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={file}
          alt=""
          width={Math.round((MARK_HEIGHT * w) / h)}
          height={MARK_HEIGHT}
          className="block max-w-[5.5rem] object-contain"
          style={{ height: MARK_HEIGHT, width: 'auto' }}
          draggable={false}
        />
      </span>
    );
  }
  const glyph = code === 'card' ? <CardGlyph /> : code === 'cod' ? <CashGlyph /> : null;
  const word = t(mark.tile, mark.tileAr);
  return (
    <span className={PLATE} style={PLATE_STYLE} {...a11y}>
      {glyph}
      {(glyph === null || labelled) && (
        <span className="whitespace-nowrap text-xs font-bold leading-none">{word}</span>
      )}
    </span>
  );
}

function DefaultPaymentMark({ decorative }: { decorative: boolean }) {
  return (
    <span className={PLATE} style={PLATE_STYLE} aria-hidden={decorative ? true : undefined}>
      <CardGlyph />
    </span>
  );
}

/** Mark for a checkout option id. */
export function getPaymentIcon(providerId: string): React.ReactNode {
  return <PaymentMark id={providerId} decorative />;
}

// Display info for a checkout option whose API row has no name or description of its own.
interface PaymentProviderInfo {
  id: string;
  name: string;
  nameAr?: string;
  description: string;
  descriptionAr?: string;
}

export const DEFAULT_PAYMENT_PROVIDERS: PaymentProviderInfo[] = [
  {
    id: 'card',
    name: 'Credit / Debit Card',
    nameAr: 'بطاقة ائتمان / خصم',
    description: 'Pay with your card',
    descriptionAr: 'ادفع ببطاقتك',
  },
  {
    id: 'meeza',
    name: 'Meeza',
    nameAr: 'ميزة',
    description: 'Pay with your Meeza card',
    descriptionAr: 'ادفع ببطاقة ميزة',
  },
  {
    id: 'wallet',
    name: 'Mobile wallet',
    nameAr: 'محفظة إلكترونية',
    description: 'Vodafone Cash, Orange Cash, e& money',
    descriptionAr: 'فودافون كاش، أورنج كاش، اتصالات كاش',
  },
  {
    id: 'valu',
    name: 'valU installments',
    nameAr: 'تقسيط فاليو',
    description: 'Pay in installments',
    descriptionAr: 'قسّط مشترياتك',
  },
  {
    id: 'payatfawry',
    name: 'Pay at Fawry',
    nameAr: 'ادفع في فوري',
    description: 'Get a reference code and pay at any Fawry outlet',
    descriptionAr: 'احصل على كود الدفع وادفع في أي منفذ فوري',
  },
  {
    id: 'cod',
    name: 'Cash on Delivery',
    nameAr: 'الدفع عند الاستلام',
    description: 'Pay when you receive your order',
    descriptionAr: 'ادفع عند استلام طلبك',
  },
];
