'use client';

/**
 * The shop holds stock for a small number of open, unpaid orders per shopper. These two pieces say so in time and say what
 * to do next. Nothing here ever looks anything up by a typed phone or email: the early notice reads only the signed-in
 * shopper's own orders of this shop, so a stranger who types a number learns nothing.
 */
import { useEffect, useState } from 'react';
import { waMeLink } from '@ebda/shared';
import StoreLink from '../../../components/StoreLink';
import { useLanguage } from '../../../contexts/LanguageContext';
import { useStore, useStoreUrl } from '../../../contexts/StoreContext';
import { api } from '../../../lib/api';
import { countOpenOrders, OPEN_ORDERS_NOTICE_FROM } from '../_lib/checkoutErrors';

const LINK = 'inline-flex min-h-11 items-center font-medium underline underline-offset-4';

/** Requests the early notice may make, 50 orders each. */
const MAX_PAGES = 4;

/** Ways to reach the shop, plus the shopper's own order list when they are signed in. */
export function OpenOrdersNextSteps({ signedIn }: { signedIn: boolean }) {
  const { t } = useLanguage();
  const { store } = useStore();
  const storeUrl = useStoreUrl();
  const whatsapp = waMeLink(store.whatsapp);
  return (
    <div className="flex flex-wrap gap-x-5 text-sm" data-testid="open-orders-next-steps">
      {signedIn && (
        <StoreLink href={storeUrl('/account/orders')} className={LINK}>
          {t('See my orders', 'شوف طلباتي')}
        </StoreLink>
      )}
      {whatsapp && (
        <a href={whatsapp} target="_blank" rel="noopener noreferrer" className={LINK}>
          {t('Message the shop on WhatsApp', 'كلّم المتجر على واتساب')}
        </a>
      )}
      {store.phone && (
        <a href={`tel:${store.phone.replace(/[^\d+]/g, '')}`} className={LINK}>
          {t('Call the shop', 'اتصل بالمتجر')}
        </a>
      )}
      {!whatsapp && !store.phone && store.email && (
        <a href={`mailto:${store.email}`} className={LINK}>
          {t('Email the shop', 'ابعت إيميل للمتجر')}
        </a>
      )}
      {!whatsapp && !store.phone && !store.email && (
        <StoreLink href={storeUrl('/contact')} className={LINK}>
          {t('Contact the shop', 'كلّم المتجر')}
        </StoreLink>
      )}
    </div>
  );
}

/** Signed-in shoppers only, before they fill in the form. It informs; the server alone decides. */
export function OpenOrdersNotice({ signedIn }: { signedIn: boolean }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(0);

  useEffect(() => {
    setOpen(0);
    if (!signedIn) return;
    let alive = true;
    // an old order can still be open behind many newer ones; the newest 200 are enough for a hint
    const count = async () => {
      let found = 0;
      for (let page = 1, pages = 1; alive && page <= pages; page++) {
        const r = await api.getOrders({ page, limit: 50 });
        if (!r.success) return;
        found += countOpenOrders(r.data?.orders);
        pages = Math.min(r.data?.meta?.totalPages ?? 1, MAX_PAGES);
      }
      if (alive) setOpen(found);
    };
    count().catch(() => {}); // only a hint: without it the order button still answers
    return () => {
      alive = false;
    };
  }, [signedIn]);

  if (open < OPEN_ORDERS_NOTICE_FROM) return null;
  return (
    <div
      role="status"
      data-testid="open-orders-notice"
      className="mb-4 rounded-[var(--radius)] border bg-muted px-4 py-3 text-sm text-foreground"
    >
      <p>
        {t(
          `You already have ${open} open orders in this shop. It may not take another cash on delivery or InstaPay order until one of them is confirmed or cancelled.`,
          `عندك طلبات لسه مفتوحة في المتجر ده (${open}). ممكن المتجر ميقبلش طلب جديد بالدفع عند الاستلام أو إنستاباي غير لما واحد منهم يتأكد أو يتلغي.`
        )}
      </p>
      <OpenOrdersNextSteps signedIn />
    </div>
  );
}
