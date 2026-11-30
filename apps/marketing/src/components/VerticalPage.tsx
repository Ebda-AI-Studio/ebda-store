import { SiteLink } from './SiteLink';
import { COPY } from '../lib/content';
import { PLANS, PRICING_PUBLISHED } from '../lib/plans';
import { egp } from '../lib/demo-stores';
import { verticalPreview } from '../lib/vertical-preview';
import { jsonLd } from '../lib/seo';
import { DEMO_STORES, SIGNUP_URL, type Locale } from '../lib/site';
import { VERTICALS, verticalLooks, type VerticalSlug } from '../lib/verticals';
import { Footer } from './Footer';
import { Header } from './Header';
import { JsonLd } from './JsonLd';
import { BRAND } from '@ebda/shared/brand';

const K = {
  ar: {
    looks: 'ثلاثة أشكال جاهزة',
    start: 'افتح متجرك',
    demo: 'شوف متجر تجريبي',
    open: 'افتح الشكل',
    note: 'صور توضيحية',
    from: 'بتبدأ من',
    perMonth: 'في الشهر',
    previewLabel: 'معاينة شكل المتجر',
    proofLabel: 'ليه ابدأ ستور',
    proof: [
      { t: 'صفر عمولة على الطلبات', d: 'بتدفع الاشتراك بس. رسوم بوابة الدفع منفصلة.' },
      { t: '14 يوم ببلاش', d: 'جرّب باقة النمو من غير ما تدفع، وبعدها تختار الباقة.' },
      {
        t: 'كاش وإنستاباي من أول يوم',
        d: 'والكارت لما تربط بوابة الدفع بتاعتك، وشحن مع شركات الشحن اللي بتتعامل معاها.',
      },
    ],
  },
  en: {
    looks: 'Three ready looks',
    start: 'Open your store',
    demo: 'See a demo store',
    open: 'Open this look',
    note: 'Illustrative photos',
    from: 'Plans start at',
    perMonth: 'a month',
    previewLabel: 'Preview of the store look',
    proofLabel: 'Why Ebda Store',
    proof: [
      {
        t: '0% commission on orders',
        d: 'You pay the subscription only. Payment gateway fees are separate.',
      },
      { t: '14 days free', d: 'Try the Growth plan without paying, then choose a plan.' },
      {
        t: 'Cash and InstaPay from day one',
        d: 'Cards once you connect your own payment gateway, and shipping with the carriers you already use.',
      },
    ],
  },
} as const;

/** An ad landing page for one vertical (marketing-levelup P2): headline, the three looks, one call to sign up. */
export function VerticalPage({ locale, slug }: { locale: Locale; slug: VerticalSlug }) {
  const v = VERTICALS[slug][locale];
  const k = K[locale];
  const looks = verticalLooks(slug, locale);
  const demo = `https://${DEMO_STORES[VERTICALS[slug].template].host}${BRAND.domains.storeSuffix}/`;
  const pv = verticalPreview(VERTICALS[slug].template);
  const from = PRICING_PUBLISHED
    ? Math.min(...PLANS.flatMap(p => (p.price ? [p.price.amountMinor] : [])))
    : 0;
  const signup = `${SIGNUP_URL}?utm_source=site&utm_medium=vertical&utm_campaign=for-${slug}`;
  return (
    <>
      <a href="#main" className="skip">
        {COPY[locale].skip}
      </a>
      <JsonLd data={jsonLd(locale, [])} />
      <Header locale={locale} page={`for/${slug}`} />
      <main id="main">
        <div className="tech-ground vt-hero">
          <div className="wrap vt-hero-in">
            <div className="vt-copy">
              <h1>{v.h1}</h1>
              <p className="lead">{v.lead}</p>
              {from && (
                <p className="vt-price">
                  {k.from} <b>{egp(locale, from / 100)}</b> {k.perMonth}
                </p>
              )}
              <p className="actions">
                <SiteLink href={signup} locale={locale} className="btn btn-primary btn-lg">
                  {k.start}
                </SiteLink>
                <a href={demo} className="btn btn-ghost btn-lg">
                  {k.demo}
                </a>
              </p>
            </div>
            <figure className="vt-device" aria-label={k.previewLabel}>
              {pv.fontHref && <link rel="stylesheet" href={pv.fontHref} />}
              <style dangerouslySetInnerHTML={{ __html: pv.css }} />
              <div className="vt-phone">
                <span className="vt-notch" aria-hidden="true" />
                <div
                  className="vt-screen"
                  dangerouslySetInnerHTML={{
                    __html: `<div inert aria-hidden="true">${pv.html}</div>`,
                  }}
                />
              </div>
            </figure>
          </div>
        </div>
        <div className="wrap page vt-body">
          <ul className="vt-proof" aria-label={k.proofLabel}>
            {k.proof.map(p => (
              <li key={p.t}>
                <b>{p.t}</b>
                <span>{p.d}</span>
              </li>
            ))}
          </ul>
          <section className="page-sec" aria-labelledby="looks-h">
            <h2 id="looks-h">{k.looks}</h2>
            <ul className="more-list">
              {looks.map(l => (
                <li key={l.id}>
                  <b>{l.name}.</b> {l.idea}{' '}
                  <a href={l.href}>
                    {k.open}
                    <span className="sr-only"> {l.name}</span>
                  </a>
                </li>
              ))}
            </ul>
            <p className="muted small">{k.note}</p>
          </section>
          <p className="actions">
            <SiteLink href={signup} locale={locale} className="btn btn-primary btn-lg">
              {k.start}
            </SiteLink>
          </p>
        </div>
      </main>
      <Footer locale={locale} />
    </>
  );
}
