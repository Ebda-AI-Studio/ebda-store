'use client';

import { LEGAL_NAME_AR_DATE } from '@ebda/shared/legal';
import { ShopChrome } from '../../components';
import { CookiePreferencesLink } from '../../components/CookiePreferencesLink';
import Link from '../../components/StoreLink';
import { useStore, useStoreContact, useStoreUrl } from '../../contexts/StoreContext';
import { useLanguage } from '../../contexts/LanguageContext';
import { formatDate } from '../../lib/format-date';
import { COOKIE_INVENTORY, type CookieEntry } from './inventory';

/**
 * The store's cookie notice: a platform page, not a merchant CMS page (the merchant cannot switch it off and it carries
 * no merchant-written text). The tables are rendered from ./inventory.ts, which tests/unit/legal-followups-1130.test.tsx
 * pins to the code (every cookie / storage write in the source must be mapped to an entry). It restates Privacy Policy
 * section 5. Update COOKIES_LAST_UPDATED in the SAME commit as any edit to the copy or the inventory (a rendered "today"
 * would be a false attestation, as in PrivacyClient). Formal register: a named legal exemption in
 * storefront-arabic-register.test.ts.
 */
const COOKIES_LAST_UPDATED = new Date(`${LEGAL_NAME_AR_DATE}T00:00:00Z`);

export default function CookiesClient() {
  const { t, language } = useLanguage();
  const { store } = useStore();
  const { email } = useStoreContact();
  const storeUrl = useStoreUrl();
  const ar = language === 'ar';
  const storeName = (ar ? store.nameAr : store.name) || store.name || store.nameAr;
  const h2 = 'text-xl font-semibold text-foreground';
  const p = 'mt-2 text-muted-foreground';
  const ul = 'mt-2 space-y-3 ps-5 list-disc text-muted-foreground';

  const list = (entries: readonly CookieEntry[]) => (
    <ul className={ul}>
      {entries.map(e => (
        <li key={e.id} data-cookie-entry={e.id}>
          <code dir="ltr" className="font-mono text-foreground">
            {e.name}
          </code>
          {': '}
          {ar ? e.ar.what : e.en.what} {t('Kept:', 'المدة:')} {ar ? e.ar.life : e.en.life}.
        </li>
      ))}
    </ul>
  );
  const by = (kind: CookieEntry['kind'], consent: CookieEntry['consent']) =>
    COOKIE_INVENTORY.filter(e => e.kind === kind && e.consent === consent);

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
            <h2 className={h2}>{t('1. Who is responsible', '1. الجهة المسؤولة')}</h2>
            <p className={p}>
              {t(
                `${storeName} decides which optional tools run on this store. Ebda Store, run by Ebda AI Studio, provides the platform and sets the cookies listed below on the store's behalf.`,
                `${storeName} هو الذي يقرر أي أدوات اختيارية تعمل في هذا المتجر. وتوفّر ابدأ ستور، التي يشغّلها ابدأ AI Studio، المنصة وتضع الملفات المذكورة أدناه نيابة عن المتجر.`
              )}{' '}
              {email
                ? t(`Questions: ${email}.`, `للاستفسار: ${email}.`)
                : t(
                    'Questions: use the contact page of the store.',
                    'للاستفسار: استخدم صفحة التواصل في المتجر.'
                  )}
            </p>
          </section>

          <section className="mb-8">
            <h2 className={h2}>{t('2. Cookies the store needs', '2. ملفات يحتاجها المتجر')}</h2>
            <p className={p}>
              {t(
                'These are set without asking, because the store cannot work without them or because you chose the setting.',
                'توضع هذه الملفات دون سؤالك، لأن المتجر لا يعمل من دونها أو لأنك اخترت الإعداد.'
              )}
            </p>
            {list(by('cookie', 'none'))}
          </section>

          <section className="mb-8">
            <h2 className={h2}>
              {t(
                '3. Optional: only after you press Accept',
                '3. اختياري: بعد الضغط على «قبول» فقط'
              )}
            </h2>
            <p className={p}>
              {t(
                'If you reject, or have not chosen yet, none of the following is set or loaded. If you accept and later withdraw, they are removed.',
                'إذا رفضت، أو لم تختر بعد، فلا يوضع ولا يُحمَّل أي مما يلي. وإذا قبلت ثم سحبت موافقتك فتُزال.'
              )}
            </p>
            {list(COOKIE_INVENTORY.filter(e => e.consent === 'marketing'))}
            <p className={p}>
              {t(
                'Ad measurement tools the store owner switched on (for example the Meta, TikTok, Snapchat or Google tags) also load only after Accept, and set their own cookies under their own policies.',
                'وأدوات قياس الإعلانات التي فعّلها صاحب المتجر (مثل وسوم Meta وTikTok وSnapchat وGoogle) لا تُحمَّل أيضًا إلا بعد «قبول»، وتضع ملفاتها الخاصة وفق سياساتها.'
              )}
            </p>
          </section>

          <section className="mb-8">
            <h2 className={h2}>{t('4. Browser storage', '4. تخزين المتصفح')}</h2>
            <p className={p}>
              {t(
                'Besides cookies, the store keeps these items in your browser. They are not sent to anyone by themselves; some are sent with your requests to the store so it can work.',
                'إلى جانب الملفات، يحفظ المتجر هذه العناصر في متصفحك. ولا تُرسل إلى أي جهة من تلقاء نفسها، وبعضها يُرسل مع طلباتك إلى المتجر ليعمل.'
              )}
            </p>
            {list([...by('local', 'none'), ...by('session', 'none')])}
          </section>

          <section className="mb-8">
            <h2 className={h2}>{t('5. Saved only if you ask', '5. لا يُحفظ إلا بطلبك')}</h2>
            <p className={p}>
              {t(
                'This is your choice, not something the store needs, and it is off until you turn it on.',
                'هذا اختيارك أنت وليس مما يحتاجه المتجر، وهو غير مفعّل حتى تفعّله.'
              )}
            </p>
            {list(COOKIE_INVENTORY.filter(e => e.consent === 'optin'))}
          </section>

          <section className="mb-8">
            <h2 className={h2}>{t('6. Changing your choice', '6. تغيير اختيارك')}</h2>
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
                'You can also delete cookies and site data from your browser settings; the cookie bar will then ask you again.',
                'ويمكنك أيضًا حذف الملفات وبيانات الموقع من إعدادات المتصفح، فيسألك الشريط مرة أخرى.'
              )}
            </p>
          </section>

          <section>
            <h2 className={h2}>{t('7. More', '7. للمزيد')}</h2>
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
