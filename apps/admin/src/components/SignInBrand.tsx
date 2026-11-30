'use client';

import Image from 'next/image';
import { useLocale } from 'next-intl';
import { BRAND, BRAND_MARKETING_URL } from '@ebda/shared';

/**
 * The one auth lockup (UIUX B1.2): the mark 28 px tall + the product name (18 px, 600) on ONE line, linking to ebda.app.
 * The studio name is not in it (it wrapped at 390); it stays in the page title and the legal footers. Night + Ebda gold only.
 */
export function SignInBrand({ product: which = 'store' }: { product?: 'store' | 'chat' | null }) {
  const isAr = useLocale() === 'ar';
  const p = which === 'chat' ? BRAND.productWhatsapp : BRAND.product;
  const name = isAr ? p.nameAr : p.nameEn;
  // `null` = not resolved yet: keep the line's width (invisible store name) rather than show a name that may be wrong.
  const unresolved = which === null;
  return (
    <a
      href={BRAND_MARKETING_URL}
      data-testid="auth-lockup"
      className="-my-0.5 flex min-h-11 items-center gap-2.5 whitespace-nowrap rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
    >
      <Image
        src="/logo-on-light.svg"
        alt=""
        width={15}
        height={28}
        className="dark:hidden"
        unoptimized
      />
      <Image
        src="/logo.svg"
        alt=""
        width={15}
        height={28}
        className="hidden dark:block"
        unoptimized
      />
      <span
        className={`whitespace-nowrap text-lg font-semibold text-foreground${unresolved ? ' invisible' : ''}`}
        aria-hidden={unresolved || undefined}
      >
        {unresolved ? BRAND.product.nameEn : name}
      </span>
    </a>
  );
}
