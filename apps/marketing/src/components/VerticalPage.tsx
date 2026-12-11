import '@/app/vertical.css';
import type { CSSProperties } from 'react';
import { SetupHelp } from './SetupHelp';
import { SiteLink } from './SiteLink';
import { COPY } from '../lib/content';
import { PLANS, PRICING_PUBLISHED } from '../lib/plans';
import { egp } from '../lib/demo-stores';
import { Journey } from './Journey';
import { verticalJourney, SAMPLE_PRODUCT } from '../lib/vertical-journeys';
import { getLook } from '@ebda/shared';
import { jsonLd } from '../lib/seo';
import { demoStoreUrl, SIGNUP_URL, type Locale } from '../lib/site';
import { VERTICALS, verticalLooks, type VerticalSlug } from '../lib/verticals';
import { Footer } from './Footer';
import { Header } from './Header';
import { JsonLd } from './JsonLd';

const RADIUS = { none: '0', sm: '4px', md: '8px', lg: '12px', xl: '18px' } as const;

const K = {
  ar: {
    looks: 'تلات أشكال جاهزة',
    start: 'افتح متجرك',
    demo: 'شوف متجر تجريبي',
    open: 'افتح الشكل',
    note: 'أمثلة توضيحية: الأسعار والمنتجات للشرح فقط.',
    journeyLabel: 'رحلة طلب واحد من صفحة المنتج للشحن',
    perMonth: 'في الشهر',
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
    note: 'Illustrative examples: products and prices are samples.',
    journeyLabel: 'One order, from the product page to the shipment',
    perMonth: 'a month',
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
  const { priceFact } = COPY[locale].hero;
  const looks = verticalLooks(slug, locale);
  const demo = demoStoreUrl(VERTICALS[slug].template, locale);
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
              <SetupHelp locale={locale} place={`for/${slug}`} />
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
                    <dt>{priceFact.l}</dt>
                    <dd>
                      {priceFact.from} {(from / 100).toLocaleString('en-US')}
                    </dd>
                  </div>
                )}
              </dl>
            </div>
            <div className="vt-journey">
              <Journey steps={verticalJourney(slug, locale)} label={k.journeyLabel} />
              <p className="muted small vt-note" data-sample-label="">
                {COPY[locale].hero.sampleNote}
              </p>
            </div>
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
            <ul className="vt-cards" aria-hidden="true">
              {looks.map(l => {
                const t = getLook(l.id)!.tokens;
                const sp = SAMPLE_PRODUCT[slug];
                return (
                  <li
                    key={l.id}
                    style={
                      {
                        '--lk-page': t.page,
                        '--lk-surface': t.surface,
                        '--lk-ink': t.ink,
                        '--lk-muted': t.muted,
                        '--lk-primary': t.primary,
                        '--lk-on': t.onPrimary,
                        '--lk-accent': t.accent,
                        '--lk-line': t.line,
                        '--lk-radius': RADIUS[t.radius],
                      } as CSSProperties
                    }
                  >
                    <b>{sp.name[locale]}</b>
                    <span className="num">{egp(locale, sp.price)}</span>
                    <span className="vt-card-btn">{l.name}</span>
                  </li>
                );
              })}
            </ul>
            <p className="muted small vt-note">{k.note}</p>
          </section>
          <p className="actions">
            <SiteLink href={signup} locale={locale} className="btn btn-primary btn-lg">
              {k.start}
            </SiteLink>
          </p>
        </div>
      </main>
      <Footer locale={locale} page={`for/${slug}`} />
    </>
  );
}
