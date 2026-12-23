import { Fragment } from 'react';
import '../../../../packages/shared/src/foundation/tokens.css';
import '../../../../packages/shared/src/foundation/tech.css';
import '@/app/home-tech.css';
import { COPY } from '../lib/content';
import { egp } from '../lib/demo-stores';
import { PLANS, PRICING_PLACEHOLDER, PRICING_PUBLISHED, comparisonRows } from '../lib/plans';
import { homeJsonLd } from '../lib/seo';
import { DAY_15, questionUrl, setupHelpUrl } from '../lib/setup-help';
import { SetupHelp } from './SetupHelp';
import {
  demoLookUrl,
  FIRST_MERCHANT,
  pagePath,
  SECTION_ORDER,
  SIGNUP_URL,
  type Locale,
  type SectionId,
} from '../lib/site';
import { Footer } from './Footer';
import { Header } from './Header';
import { JsonLd } from './JsonLd';
import { Reveal, ScrollFx } from './Motion';
import { Notice } from './Notice';
import { StickyCta } from './StickyCta';
import { Journey } from './Journey';
import { BillingToggle } from './BillingToggle';
import { Phone } from './Devices';
import { STORY_FRAMES } from '../lib/story-frames';
import { PageLink } from './PageLink';
import { SiteLink } from './SiteLink';
import { WhatsApp } from './WhatsApp';
import { FeatureVisuals } from './FeatureVisuals';
import { HomeCapabilities } from './Capabilities';
import { AiNative } from './AiNative';
import { HeroHeaderTone } from './HeroHeaderTone';

/** The lowest monthly price in the plan catalogue ("1,490"), for the third hero fact. */
const FROM_PRICE = Math.min(
  ...PLANS.flatMap(p => (p.price ? [p.price.amountMinor / 100] : []))
).toLocaleString('en-US');

/** The payment gateways and carriers a merchant can connect today (logo file id, name): InstaPay is built in; Paymob, Kashier and FawryPay need the merchant's own account. */
const PAY_LOGOS = [
  ['instapay', 'InstaPay'],
  ['paymob', 'Paymob'],
  ['kashier', 'Kashier'],
  ['fawry', 'FawryPay'],
] as const;
const SHIP_LOGOS = [
  ['bosta', 'Bosta'],
  ['shipblu', 'ShipBlu'],
  ['mylerz', 'Mylerz'],
  ['aramex', 'Aramex'],
] as const;

/** The hero phone shows the last story frame: the finished store. */
const HERO_FRAME = STORY_FRAMES[STORY_FRAMES.length - 1];

function Section({
  id,
  title,
  className = '',
  children,
}: {
  id: SectionId;
  title: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <section id={id} className={`section ${className}`.trim()} aria-labelledby={`${id}-h`}>
      <div className="wrap">
        <h2 id={`${id}-h`} data-rv>
          {title}
        </h2>
        {children}
      </div>
    </section>
  );
}

export function Home({ locale }: { locale: Locale }) {
  const c = COPY[locale];
  // yearly saving across the plans (annual total vs 12 monthly payments), shown on the yearly toggle; 0 when pricing is unpublished
  const yearlySaving = PRICING_PUBLISHED
    ? Math.min(
        ...PLANS.flatMap(p =>
          p.price ? [Math.round(100 - (p.annualMinor / (12 * p.price.amountMinor)) * 100)] : []
        )
      )
    : 0;
  const renderers: Record<SectionId, () => React.ReactNode> = {
    journey: () => (
      <Section id="journey" title={c.journey.title}>
        <Journey steps={c.journey.steps} label={c.journey.label} />
      </Section>
    ),
    features: () => (
      <Section id="features" title={c.features.title}>
        <FeatureVisuals
          copy={c.features.hero}
          locale={locale}
          sampleNote={c.hero.sampleNote}
          notice={c.story}
        />
        <HomeCapabilities locale={locale} />
      </Section>
    ),
    ainative: () => <AiNative locale={locale} />,
    pricing: () => (
      <Section id="pricing" title={c.pricing.title}>
        {PRICING_PUBLISHED && <BillingToggle locale={locale} saving={yearlySaving} />}
        <Reveal className="plans-wrap">
          <ul className="plans">
            {PLANS.map((p, i) => (
              <li
                key={p.id}
                className="plan"
                data-plan={p.id}
                style={{ '--i': i } as React.CSSProperties}
              >
                {p.id === 'growth' && <span className="plan-flag">{c.pricing.trial}</span>}
                <h3>{p.name[locale]}</h3>
                <p className="muted plan-tag">{p.tagline[locale]}</p>
                <p className="price">
                  <span data-bill="month">
                    {PRICING_PUBLISHED && p.price
                      ? egp(locale, p.price.amountMinor / 100)
                      : PRICING_PLACEHOLDER[locale]}
                    <span className="per"> {c.pricing.perMonth}</span>
                  </span>
                  {PRICING_PUBLISHED && p.price && (
                    <span data-bill="year">
                      {egp(locale, p.annualMinor / 100)}
                      <span className="per"> {locale === 'ar' ? 'في السنة' : 'a year'}</span>
                    </span>
                  )}
                </p>
                <p className="muted small" data-bill="month">
                  {c.pricing.annual}: {egp(locale, p.annualMinor / 100)}
                </p>
                <p className="muted small plan-norefund" data-bill="year">
                  {c.pricing.noRefund}{' '}
                  <PageLink href={`${pagePath(locale, 'refund')}/`}>
                    {c.pricing.refundLink}
                  </PageLink>
                </p>
                <ul className="plan-features">
                  {p.features[locale].map(f => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
                {/* one main button per billing period, so the sign-up matches the price on screen (CSS picks one) */}
                {(['month', 'year'] as const).map(period => (
                  <span key={period} className="plan-go" data-bill={period}>
                    <SiteLink
                      href={`${SIGNUP_URL}?plan=${p.id}&interval=${period}`}
                      locale={locale}
                      className={`btn ${p.id === 'growth' ? 'btn-primary' : 'btn-ghost'}`}
                      data-plan-cta={period === 'month' ? p.id : `${p.id}-yearly`}
                    >
                      {
                        // "باقة النمو" is a noun pair; "الأساسية" is an adjective, so it reads "بالباقة الأساسية"
                        locale === 'ar' && p.name.ar.endsWith('ية')
                          ? c.pricing.planCta.replace('بباقة {plan}', `بالباقة ${p.name.ar}`)
                          : c.pricing.planCta.replace('{plan}', p.name[locale])
                      }
                    </SiteLink>
                  </span>
                ))}
                <SiteLink
                  href={`${SIGNUP_URL}?plan=${p.id}&interval=year`}
                  locale={locale}
                  className="plan-annual"
                  data-plan-cta-annual={p.id}
                  data-bill="month"
                >
                  {c.pricing.planCtaAnnual}
                </SiteLink>
              </li>
            ))}
          </ul>
        </Reveal>
        <p className="muted small">{c.pricing.note}</p>
        <div data-day-15="">
          <h3>{DAY_15[locale].q}</h3>
          <ul className="more-list">
            {DAY_15[locale].lines.map(l => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </div>
        <SetupHelp locale={locale} place="pricing" />
        <details className="compare-details">
          <summary>{c.pricing.compareTitle}</summary>
          <div className="compare-wrap">
            <table className="compare">
              <caption>{c.pricing.compareTitle}</caption>
              <thead>
                <tr>
                  <td />
                  {PLANS.map(p => (
                    <th key={p.id} scope="col" data-plan={p.id}>
                      {p.name[locale]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {comparisonRows(locale).map(r => (
                  <tr key={r.label}>
                    <th scope="row">{r.label}</th>
                    {r.cells.map((v, i) => (
                      <td key={PLANS[i].id} data-plan={PLANS[i].id}>
                        {typeof v === 'boolean' ? (
                          <span
                            className={v ? 'yes' : 'no'}
                            title={v ? c.pricing.yes : c.pricing.no}
                          >
                            <span aria-hidden="true">{v ? '✓' : '–'}</span>
                            <span className="sr-only">{v ? c.pricing.yes : c.pricing.no}</span>
                          </span>
                        ) : (
                          v
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {/* the table carries a yearly price row too */}
          <p className="muted small table-norefund" data-bill="year">
            {c.pricing.noRefund}{' '}
            <PageLink href={`${pagePath(locale, 'refund')}/`}>{c.pricing.refundLink}</PageLink>
          </p>
        </details>
      </Section>
    ),
    faq: () => (
      <Section id="faq" title={c.faq.title} className="faq-section">
        <div className="faq-col">
          <div className="faq">
            {c.faq.items.map(i => (
              <details key={i.q}>
                <summary>{i.q}</summary>
                <p>{i.a}</p>
              </details>
            ))}
          </div>
          <p className="faq-more">
            {c.whatsapp.faq}{' '}
            <WhatsApp
              label={c.whatsapp.label}
              ariaLabel={c.whatsapp.aria}
              locale={locale}
              href={questionUrl(locale, 'faq')}
            />
          </p>
        </div>
      </Section>
    ),
    start: () => (
      <Section id="start" title={c.start.title} className="closing">
        {c.start.lead && <p className="lead">{c.start.lead}</p>}
        <p className="actions">
          <SiteLink href={SIGNUP_URL} locale={locale} className="btn btn-primary btn-lg">
            {c.start.cta}
          </SiteLink>
          <WhatsApp
            label={c.whatsapp.label}
            ariaLabel={c.whatsapp.aria}
            locale={locale}
            href={setupHelpUrl(locale, '')}
          />
        </p>
        {FIRST_MERCHANT && (
          <p className="merchant" data-testid="first-merchant">
            <span className="muted small">{c.start.firstMerchantLabel}</span>{' '}
            <strong>{FIRST_MERCHANT.name}</strong>{' '}
            <span className="muted" dir="ltr">
              {FIRST_MERCHANT.domain}
            </span>
          </p>
        )}
      </Section>
    ),
  };

  return (
    <>
      <a href="#main" className="skip">
        {c.skip}
      </a>
      <JsonLd data={homeJsonLd(locale)} />
      <Header locale={locale} page="" />
      <main id="main">
        <section className="hero ebda-hero-night ebda-tech band-dark" aria-labelledby="hero-h">
          <div className="wrap hero-inner">
            <div className="hero-copy">
              <h1 id="hero-h">{c.hero.h1}</h1>
              <p className="hero-sub">{c.hero.sub}</p>
              <p className="actions">
                <SiteLink href={SIGNUP_URL} locale={locale} className="btn btn-primary btn-lg">
                  {c.hero.cta}
                </SiteLink>
              </p>
              <SetupHelp locale={locale} place="" />
              <dl className="facts">
                {c.hero.facts.map(f => (
                  <div key={f.l}>
                    <dt>{f.n}</dt>
                    <dd>{f.l}</dd>
                  </div>
                ))}
                <div>
                  <dt>
                    {c.hero.priceFact.from} {FROM_PRICE}
                  </dt>
                  <dd>{c.hero.priceFact.l}</dd>
                </div>
              </dl>
              <p className="hero-agent">
                <SiteLink href={demoLookUrl('qamar', 'atelier', locale)} locale={locale}>
                  {c.hero.demoLine}
                </SiteLink>
              </p>
            </div>
            {/* The finished store in the same phone the story below builds (Ruling STORE-IPHONE-1), lit by one brass light, with the product running around it:
                an AI job, an order, another AI job, a parcel (Ruling HOME-MORE-TECH-1). CSS only, run once, then they rest. */}
            <div className="ebda-hero-visual" aria-hidden="true">
              <Phone className="hero-phone">
                {/* The ONE replaceable media slot of the hero: the phone screen, a fixed box (width 0.932 x the phone width, height 2.076 x the phone width, so
                    298 x 665 CSS px at the 320px desktop phone; ratio 0.449), so swapping the content never shifts layout. A future silent loop would replace the
                    <picture> here with this still as its poster: loaded only after idle + visible, never under reduced motion, data-saver or a slow
                    connection, with a pause control. Today's still stays the largest paint and the complete experience. Safe areas: docs in the builder handoff. */}
                <div className="story-screen" data-media-slot="hero-phone">
                  <picture className="hero-frame">
                    <source type="image/avif" srcSet={`/devices/${HERO_FRAME.name}.avif`} />
                    <img
                      src={`/devices/${HERO_FRAME.name}.webp`}
                      width={HERO_FRAME.w}
                      height={HERO_FRAME.h}
                      alt=""
                      loading="eager"
                      fetchPriority="high"
                      decoding="async"
                    />
                  </picture>
                </div>
              </Phone>
              <ol className="ebda-events" aria-label={c.hero.eventsLabel}>
                {c.hero.events.map((e, i) => (
                  <Notice
                    key={e.d}
                    app={c.story.app}
                    now={c.story.now}
                    title={e.t}
                    line={e.d}
                    i={i}
                    side={i % 2 === 0 ? 'l' : 'r'}
                  />
                ))}
              </ol>
            </div>
            {/* right under the phone and outside the aria-hidden visual, so everyone gets it: the order notices are samples */}
            <p className="adm-note hero-sample" data-sample-label="">
              {c.hero.sampleNote}
            </p>
          </div>
          {/* The payment and shipping strap (Ruling MKT-PROVIDER-STRIP-2, Ahmad 2026-12-07: "i need a strap so people can know"; it replaces MKT-NO-PROVIDER-STRIP-1).
              Only providers a merchant can switch on today (apps/api payment-providers registry + carriers registry; cards and wallets need the merchant's own gateway
              account, which the chip says). Official logos already in the repo (apps/admin provider-logos, SOURCES.md), two quiet rows, never auto-scrolling. */}
          <div className="wrap ebda-strip" role="group" aria-label={c.hero.strip.label}>
            <div className="ebda-strip-row">
              <p className="strip-label">{c.hero.strip.pay}</p>
              <ul className="ebda-strip-logos" role="list">
                <li className="ebda-strip-chip">{c.hero.strip.cod}</li>
                <li className="ebda-strip-chip">{c.hero.strip.cards}</li>
                {PAY_LOGOS.map(([id, name]) => (
                  <li key={id}>
                    <img
                      src={`/providers/${id}.webp`}
                      alt={name}
                      width={96}
                      height={28}
                      loading="lazy"
                      decoding="async"
                    />
                  </li>
                ))}
              </ul>
            </div>
            <div className="ebda-strip-row">
              <p className="strip-label">{c.hero.strip.ship}</p>
              <ul className="ebda-strip-logos" role="list">
                {SHIP_LOGOS.map(([id, name]) => (
                  <li key={id}>
                    <img
                      src={`/providers/${id}.webp`}
                      alt={name}
                      width={96}
                      height={28}
                      loading="lazy"
                      decoding="async"
                    />
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>
        {/* Who makes the Store (NAME-AR-AI-STUDIO-1223). Outside the hero: the hero names the product only. `bdi` keeps «ابدأ AI Studio» in its own order. */}
        <p className="wrap made-by">
          {c.madeBy.words} <bdi>{c.madeBy.name}</bdi>.
        </p>
        <ScrollFx />
        <HeroHeaderTone />
        {SECTION_ORDER.map(id => (
          <Fragment key={id}>{renderers[id]()}</Fragment>
        ))}
      </main>
      <StickyCta label={c.hero.cta} locale={locale} />
      <Footer locale={locale} page="" />
    </>
  );
}
