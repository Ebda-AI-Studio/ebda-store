'use client';

/**
 * `/cart/from-wa?t=<token>` (Ruling WA-RPC-3): POST the signed token to the store's API, which copies its lines into THIS browser's
 * session cart (re-priced by the Store; idempotent), then send the shopper to /cart with the token gone from the URL. A refused or
 * expired link still lands on the normal cart, with a message that says so: the shopper is never stranded on an error page.
 *
 * Speed: a new guest used to wait for four requests in a row (read the cart, add the lines, read it again, load /cart). Now the lines
 * are added while CartContext reads the cart, and /cart is loaded meanwhile. The cart is read again only after BOTH are done, so the
 * start-up read can never overwrite the added lines. A browser that holds its own unsent lines still waits for them to be sent first.
 */

import { useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useToast } from '@ebda/ui';
import { hasLocalCart, useCart } from '../../../contexts/CartContext';
import { useLanguage } from '../../../contexts/LanguageContext';
import { api } from '../../../lib/api';
import { useStore, useStoreUrl } from '../../../contexts/StoreContext';

type Outcome = 'added' | 'some' | 'personalise' | 'refused' | 'failed';

type Named = { name: string; nameAr: string | null };
type Redeemed = {
  added: number;
  unavailable: number;
  personalise?: Named[];
  unavailableNames?: Named[];
};

/** Two sizes of one product are two entries (the counts need both): each name once. */
const namesOf = (list: Named[], ar: boolean) =>
  [...new Set(list.map(p => (ar && p.nameAr) || p.name))].join(ar ? '، ' : ', ');

/** [title en, title ar, text en, text ar] */
const MESSAGES: Record<
  Exclude<Outcome, 'added' | 'personalise'>,
  [string, string, string, string]
> = {
  refused: [
    'This link no longer works',
    'اللينك ده مبقاش شغال',
    'It has expired or is not complete. Ask for a new link, or choose the products here.',
    'اللينك انتهى أو ناقص. اطلب لينك جديد، أو اختار المنتجات من هنا.',
  ],
  failed: [
    'We could not add the products',
    'معرفناش نضيف المنتجات',
    'Please open the link again.',
    'افتح اللينك مرة تانية من فضلك.',
  ],
  some: [
    'Some products are not available now',
    'في منتجات مش متاحة دلوقتي',
    'Check your cart before you order.',
    'راجع السلة قبل ما تطلب.',
  ],
};

export default function WaCheckoutRedeem() {
  const router = useRouter();
  const storeUrl = useStoreUrl();
  const params = useSearchParams();
  const { store } = useStore();
  const { isReady, refetchCart } = useCart();
  const { t } = useLanguage();
  const { addToast } = useToast();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [waiting, setWaiting] = useState<Named[]>([]);
  const [gone, setGone] = useState<Named[]>([]);
  const sentRef = useRef(false);
  const leftRef = useRef(false);
  const storeId = store?.id && store.id !== 'demo' ? store.id : null;

  useEffect(() => {
    if (sentRef.current || (!isReady && (!storeId || hasLocalCart(storeId)))) return;
    sentRef.current = true;
    router.prefetch(storeUrl('/cart'));
    api
      .post<Redeemed>('/public/cart/from-wa', {
        token: params.get('t') ?? '',
      })
      .then(
        res => {
          if (res.success) {
            const missed = res.data?.unavailable ?? 0;
            const text = res.data?.personalise ?? [];
            setWaiting(text);
            // named only when every missing line has a name: a partial list would read as the whole of it
            const names = res.data?.unavailableNames ?? [];
            setGone(names.length === missed ? names : []);
            // only when personal text is ALL that is missing; anything else keeps the general notice
            setOutcome(!missed ? 'added' : text.length === missed ? 'personalise' : 'some');
          } else setOutcome(res.error?.code === 'CART_LINK_INVALID' ? 'refused' : 'failed');
        },
        () => setOutcome('failed')
      );
  }, [isReady, params, router, storeId, storeUrl]);

  useEffect(() => {
    if (!outcome || !isReady || leftRef.current) return;
    leftRef.current = true;
    if (outcome === 'personalise') {
      // the words a quick-add uses for the same case (CartContext), with the product names
      addToast({
        type: 'warning',
        duration: 15000,
        title: t('Personalise it first', 'اكتب التخصيص الأول'),
        message: t(namesOf(waiting, false), namesOf(waiting, true)),
      });
    } else if (outcome !== 'added') {
      const [title, titleAr, text, textAr] = MESSAGES[outcome];
      addToast({
        type: outcome === 'some' ? 'warning' : 'error',
        duration: 15000,
        title: t(title, titleAr),
        message:
          outcome === 'some' && gone.length > 0
            ? t(
                `Not added to your cart: ${namesOf(gone, false)}. ${text}`,
                `اللي متضافش للسلة: ${namesOf(gone, true)}. ${textAr}`
              )
            : t(text, textAr),
      });
    }
    void refetchCart()
      .catch(() => {})
      .finally(() => router.replace(storeUrl('/cart')));
  }, [addToast, gone, isReady, outcome, refetchCart, router, storeUrl, t, waiting]);

  return (
    <main
      role="status"
      className="mx-auto flex min-h-[40vh] w-full max-w-md flex-col items-center justify-center gap-4 px-4 text-center"
    >
      <div
        className="h-6 w-6 animate-spin rounded-full border-2 border-muted border-t-foreground"
        aria-hidden
      />
      <p>{t('Getting your cart ready', 'بنجهّز السلة بتاعتك')}</p>
    </main>
  );
}
