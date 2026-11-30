'use client';

import { ShopChrome } from '../../components';
import { CookiePreferencesLink } from '../../components/CookiePreferencesLink';
import { useStore, useStoreUrl } from '../../contexts/StoreContext';
import { useLanguage } from '../../contexts/LanguageContext';
import { formatDate } from '../../lib/format-date';
import Link from '../../components/StoreLink';

/**
 * The store's cookie notice: a platform page, not a merchant CMS page (the merchant cannot switch it off and it carries
 * no merchant-written text). It lists the cookies the storefront code really sets (names and lifetimes live in
 * ConsentContext.tsx, LanguageContext.tsx, AffiliateTracker.tsx and apps/api auth.routes.ts) and restates Privacy
 * Policy section 5. Update COOKIES_LAST_UPDATED in the SAME commit as any edit to the copy or to those cookies
 * (a rendered "today" would be a false attestation, as in PrivacyClient).
 */
const COOKIES_LAST_UPDATED = new Date('2026-11-30T00:00:00Z');

export default function CookiesClient() {
  const { t, language } = useLanguage();
  const { store } = useStore();
  const storeUrl = useStoreUrl();
  const h2 = 'text-xl font-semibold text-foreground';
  const p = 'mt-2 text-muted-foreground';
  const ul = 'mt-2 list-disc space-y-1 ps-5 text-muted-foreground';
  return (
    <ShopChrome>
      <div className="mx-auto w-full max-w-3xl flex-1 px-4 py-12 sm:px-6 lg:px-8">
        <div className="text-center">
          <h1 className="text-3xl font-bold text-foreground">
            {t('Cookie notice', 'إشعار ملفات تعريف الارتباط')}
          </h1>
          <p className="mt-2 text-muted-foreground">
            {t('Last updated:', 'آخر تحديث:')}{' '}
            {formatDate(COOKIES_LAST_UPDATED, {
              timezone: store.timezone,
              language,
              style: 'long',
            })}
          </p>
        </div>

        <div className="mt-12 rounded-xl border bg-card p-6 shadow-sm sm:p-8">
          <section className="mb-8">
            <h2 className={h2}>{t('1. Cookies this store needs', '1. ملفات يحتاجها المتجر')}</h2>
            <ul className={ul}>
              <li>
                {t(
                  'force-cookie-consent: remembers your choice on the cookie bar. Kept for 1 year.',
                  'force-cookie-consent: يحفظ اختيارك في شريط الكوكيز لمدة سنة.'
                )}
              </li>
              <li>
                {t(
                  'force-language: remembers the language you picked. Kept for 1 year.',
                  'force-language: يحفظ اللغة التي اخترتها لمدة سنة.'
                )}
              </li>
              <li>
                {t(
                  'token and refresh_token: keep you signed in. They are set only if you sign in to an account, and are not readable by scripts on the page. Kept for up to 1 year.',
                  'token وrefresh_token: يُبقيانك مسجّلًا في حسابك. ولا يوضعان إلا إذا سجّلت الدخول، ولا تستطيع نصوص الصفحة قراءتهما. ويُحفظان حتى سنة.'
                )}
              </li>
              <li>
                {t(
                  'Your cart is kept in your browser storage on this device, not in a cookie.',
                  'تُحفظ سلتك في تخزين المتصفح على جهازك، وليس في ملف ارتباط.'
                )}
              </li>
            </ul>
          </section>

          <section className="mb-8">
            <h2 className={h2}>
              {t('2. Optional cookies, only after Accept', '2. ملفات اختيارية، بعد القبول فقط')}
            </h2>
            <p className={p}>
              {t(
                'If the store owner switched on ad measurement (for example the Meta, TikTok or Snapchat pixel), it loads only after you press Accept on the cookie bar. If you reject, it does not load. These providers set their own cookies under their own policies.',
                'إذا فعّل صاحب المتجر قياس الإعلانات (مثل بيكسل Meta أو TikTok أو Snapchat) فلا يُحمَّل إلا بعد أن تضغط «قبول» في شريط الكوكيز. وإذا رفضت فلا يُحمَّل. وتضع هذه الجهات ملفاتها الخاصة وفق سياساتها.'
              )}
            </p>
            <p className={p}>
              {t(
                'affiliate_ref: if you arrive through an affiliate link, it remembers the referral code for 30 days so the referrer can be credited.',
                'affiliate_ref: إذا وصلت عبر رابط إحالة فإنه يحفظ كود الإحالة لمدة 30 يومًا ليُحتسب للمُحيل.'
              )}
            </p>
          </section>

          <section className="mb-8">
            <h2 className={h2}>{t('3. Changing your choice', '3. تغيير اختيارك')}</h2>
            <p className={p}>
              {t(
                'You can accept or reject again at any time:',
                'يمكنك القبول أو الرفض من جديد في أي وقت:'
              )}
            </p>
            <p className="mt-3">
              <CookiePreferencesLink className="inline-flex min-h-11 min-w-11 items-center underline underline-offset-4 hover:text-foreground" />
            </p>
            <p className={p}>
              {t(
                'You can also delete cookies from your browser settings; the cookie bar will then ask you again.',
                'ويمكنك أيضًا حذف الملفات من إعدادات المتصفح، فيسألك الشريط مرة أخرى.'
              )}
            </p>
          </section>

          <section>
            <h2 className={h2}>{t('4. More', '4. للمزيد')}</h2>
            <p className={p}>
              {t('How we handle your data is in the ', 'طريقة تعاملنا مع بياناتك في ')}
              <Link
                href={storeUrl('/privacy')}
                className="inline-flex min-h-11 items-center underline underline-offset-4"
              >
                {t('Privacy Policy', 'سياسة الخصوصية')}
              </Link>
              .
            </p>
          </section>
        </div>
      </div>
    </ShopChrome>
  );
}
