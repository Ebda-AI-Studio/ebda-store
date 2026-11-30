import { SiteLink } from './SiteLink';
import { COPY } from '../lib/content';
import { PLANS, PRICING_PUBLISHED } from '../lib/plans';
import { egp } from '../lib/demo-stores';
import { ShotFrame } from './ShotFrame';
import { jsonLd } from '../lib/seo';
import { DEMO_STORES, SIGNUP_URL, type Locale } from '../lib/site';
import { VERTICALS, verticalLooks, type VerticalSlug } from '../lib/verticals';
import { Footer } from './Footer';
import { Header } from './Header';
import { JsonLd } from './JsonLd';
import { BRAND } from '@ebda/shared/brand';

const K = {
  ar: {
    looks: 'تلات أشكال جاهزة',
    start: 'افتح متجرك',
    demo: 'شوف متجر تجريبي',
    open: 'افتح الشكل',
    note: 'صور توضيحية',
    from: 'اشتراك شهري يبدأ من',
    perMonth: 'في الشهر',
    heroAlt: 'شكل متجر تجريبي بالقالب ده',
    gridAlt: 'صفحة المنتجات في متجر تجريبي بالقالب ده',
    factsLabel: 'الأسعار والشروط',
    commission: 'عمولة على الطلبات',
    trial: 'تجربة مجانية',
    proofLabel: 'ليه ابدأ ستور',
    proof: [
      {
        t: 'كاش وإنستاباي من أول يوم',
        d: 'والكارت لما تربط بوابة الدفع بتاعتك، وشحن مع شركات الشحن اللي بتتعامل معاها.',
      },
      { t: 'تعدّل متجرك بنفسك', d: 'غيّر الألوان والصور من الموبايل، من غير مبرمج.' },
      { t: 'جرّب قبل ما تفتح', d: 'متجر تجريبي شغال بنفس الشكل، تلف فيه وتشوف.' },
    ],
  },
  en: {
    looks: 'Three ready looks',
    start: 'Open your store',
    demo: 'See a demo store',
    open: 'Open this look',
    note: 'Illustrative photos',
    from: 'Monthly plans from',
    perMonth: 'a month',
    heroAlt: 'A demo store built on this template',
    gridAlt: 'The product listing of a demo store built on this template',
    factsLabel: 'Pricing and terms',
    commission: 'commission on orders',
    trial: 'free trial',
    proofLabel: 'Why Ebda Store',
    proof: [
      {
        t: 'Cash and InstaPay from day one',
        d: 'Cards once you connect your own payment gateway, and shipping with the carriers you already use.',
      },
      {
        t: 'Edit it yourself',
        d: 'Change colours and photos from your phone, no developer needed.',
      },
      { t: 'Try before you open', d: 'A working demo store in this look, ready to browse.' },
    ],
  },
} as const;

/** An ad landing page for one vertical (marketing-levelup P2): headline, the three looks, one call to sign up. */
export function VerticalPage({ locale, slug }: { locale: Locale; slug: VerticalSlug }) {
  const v = VERTICALS[slug][locale];
  const k = K[locale];
  const looks = verticalLooks(slug, locale);
  const demo = `https://${DEMO_STORES[VERTICALS[slug].template].host}${BRAND.domains.storeSuffix}/`;
  const tpl = VERTICALS[slug].template;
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
        <div className="vt-hero">
          <div className="wrap vt-hero-in">
            <div className="vt-copy">
              <h1>{v.h1}</h1>
              <p className="lead">{v.lead}</p>
              <p className="actions">
                <SiteLink href={signup} locale={locale} className="btn btn-primary btn-lg">
                  {k.start}
                </SiteLink>
                <a href={demo} className="vt-demo">
                  {k.demo}
                </a>
              </p>
              <dl className="vt-facts" aria-label={k.factsLabel}>
                <div>
                  <dt>{k.commission}</dt>
                  <dd>0%</dd>
                </div>
                <div>
                  <dt>{k.trial}</dt>
                  <dd>{locale === 'ar' ? '14 يوم' : '14 days'}</dd>
                </div>
                {from > 0 && (
                  <div>
                    <dt>{k.from}</dt>
                    <dd>{egp(locale, from / 100)}</dd>
                  </div>
                )}
              </dl>
            </div>
            <ShotFrame name={`${tpl}-hero`} alt={k.heroAlt} eager />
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
            <ul className="vt-looks">
              {looks.map(l => (
                <li key={l.id}>
                  <span className="vt-look-name">{l.name}</span>
                  <span className="vt-look-idea">{l.idea}</span>
                  <a href={l.href} className="vt-look-open">
                    {k.open}
                    <span className="sr-only"> {l.name}</span>
                  </a>
                </li>
              ))}
            </ul>
            <ShotFrame name={`${tpl}-grid`} alt={k.gridAlt} />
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
