'use client';

/**
 * A small "install the app" message (question 108, GROUP-A-1222). Only for a shop that switched it on: the key is new
 * (`installMessageEnabled`), so a shop that existed before, whose old default-on value nobody chose, shows nothing.
 * Never on a page with a buy button (product, bundle, look, cart, checkout): the card would sit over it. An iPhone has
 * no install offer, so it reads how to do it. A computer is told to install, not about a home screen.
 * It also waits until the cookie notice is answered: both sit at the bottom and the card would hide its buttons.
 */
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useConsent } from '../contexts/ConsentContext';
import { useLanguage } from '../contexts/LanguageContext';
import { useStore } from '../contexts/StoreContext';
import { isStorefrontPwaActive } from '../lib/pwa/pwa-active';

type InstallOffer = Event & { prompt: () => Promise<unknown> };
/** One product, bundle or look, the cart and the checkout. The list `/products` is not one of them. */
const HAS_BUY_BUTTON = /\/(cart|checkout)(\/|$)|\/(products|bundles|looks)\/[^/]/;

/**
 * "Not now" holds until the next full load. Nothing is stored on the phone: a stored key needs its own line on the
 * shop's /cookies page, which is legal text.
 */
// pq-allow(unused-export): the test resets it between cases; the component is its only other user
export const installMessage = { dismissed: false };

export function InstallAppMessage() {
  const { store } = useStore();
  const { t } = useLanguage();
  const { hasDecided } = useConsent();
  const pathname = usePathname() ?? '/';
  const enabled = isStorefrontPwaActive(store) && store.pwaSettings?.installMessageEnabled === true;
  const [offer, setOffer] = useState<InstallOffer | null>(null);
  const [iphone, setIphone] = useState(false);
  const [closed, setClosed] = useState(false);
  const [computer, setComputer] = useState(false);

  useEffect(() => {
    if (!enabled || installMessage.dismissed) return;
    // Already opened as the app.
    if (window.matchMedia('(display-mode: standalone)').matches) return;
    if ((navigator as { standalone?: boolean }).standalone === true) return;
    setIphone(/iphone|ipad|ipod/i.test(navigator.userAgent));
    setComputer(window.matchMedia('(pointer: fine)').matches);
    const keep = (event: Event) => {
      event.preventDefault();
      setOffer(event as InstallOffer);
    };
    window.addEventListener('beforeinstallprompt', keep);
    return () => window.removeEventListener('beforeinstallprompt', keep);
  }, [enabled]);

  if (!enabled || !hasDecided || closed || (!offer && !iphone) || HAS_BUY_BUTTON.test(pathname)) {
    return null;
  }

  const close = () => {
    installMessage.dismissed = true;
    setClosed(true);
  };
  const add = () => {
    close();
    void offer?.prompt();
  };
  const name = store.nameAr || store.name;
  const title = computer
    ? t(`Install ${store.name} on your computer`, `ثبّت ${name} على جهازك`)
    : t(`Add ${store.name} to your home screen`, `ضيف ${name} على شاشة موبايلك`);

  return (
    <div
      role="region"
      aria-label={title}
      className="fixed bottom-[calc(72px+env(safe-area-inset-bottom))] md:bottom-4 left-1/2 z-[9998] flex w-[min(92vw,340px)] -translate-x-1/2 flex-col items-center gap-1 rounded-2xl border border-border bg-card px-5 py-4 text-center shadow-2xl"
    >
      <span className="text-sm font-semibold leading-snug text-foreground">{title}</span>
      {iphone && !offer && (
        <span className="text-xs leading-snug text-muted-foreground">
          {t(
            'Tap Share, then choose “Add to Home Screen”.',
            'دوس زرار المشاركة واختار «إضافة إلى الشاشة الرئيسية».'
          )}
        </span>
      )}
      <div className="mt-2 flex items-center gap-2">
        {offer && (
          <button
            type="button"
            onClick={add}
            className="min-h-11 rounded-lg bg-primary px-4 text-xs font-medium text-primary-foreground hover:bg-primary/90"
          >
            {computer ? t('Install', 'ثبّته') : t('Add', 'ضيفه')}
          </button>
        )}
        <button
          type="button"
          onClick={close}
          className="min-h-11 rounded-lg border border-input px-4 text-xs text-muted-foreground hover:bg-muted"
        >
          {t('Not now', 'بعدين')}
        </button>
      </div>
    </div>
  );
}
