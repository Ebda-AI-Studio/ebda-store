import { Fragment } from 'react';
import '../../../../packages/shared/src/foundation/tokens.css';
import '../../../../packages/shared/src/foundation/tech.css';
import '@/app/home-tech.css';
import '@/app/chat-tech.css';
import { PageLink } from './PageLink';
import {
  BRAND,
  CHAT_SELF_START,
  chatStart,
  WHATSAPP_MONTHLY_PACKAGES,
  whatsappYearlyOf,
  type WhatsAppBasePackageId,
  type WhatsAppPackageDef,
} from '@ebda/shared/brand';
import { COPY } from '../lib/content';
import { egp } from '../lib/demo-stores';
import { whatsappJsonLd } from '../lib/seo';
import { HOME, type Locale } from '../lib/site';
import { WHATSAPP_PAGE, WHATSAPP_YEARLY_SAVING_PCT } from '../lib/whatsapp-page';
import { Footer } from './Footer';
import { Header } from './Header';
import { HeroHeaderTone } from './HeroHeaderTone';
import { Reveal } from './Motion';
import { StickyCta } from './StickyCta';
import { JsonLd } from './JsonLd';
import { SiteLink } from './SiteLink';

type PaidPackageId = Exclude<WhatsAppBasePackageId, 'store-included'>;

/** The lowest monthly package price, for the hero fact (from the package constant, never typed). */
const FROM_MINOR = Math.min(
  ...WHATSAPP_MONTHLY_PACKAGES.filter(p => p.priceMinor > 0).map(p => p.priceMinor)
);

/** The card's lines, from the package constant (never typed): seats and AI replies. */
function packageLines(locale: Locale, pkg: WhatsAppPackageDef): string[] {
  const c = WHATSAPP_PAGE[locale].pricing;
  return [c.members(pkg.features.members), c.aiCredits(pkg.features.ai_credits)];
}

/** Label and value lines inside an example screen. */
function Figures({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="chat-figures">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>
            <bdi>{v}</bdi>
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Four package cards and a monthly/yearly switch (CSS only, like the Store plans); prices from WHATSAPP_PACKAGES. */
function Pricing({ locale }: { locale: Locale }) {
  const c = WHATSAPP_PAGE[locale].pricing;
  return (
    <section className="section" aria-labelledby="wa-pricing-h" id="pricing">
      <div className="wrap">
        <h2 id="wa-pricing-h">{c.title}</h2>
        <p className="lead">{c.lead}</p>
        <Reveal className="plans-wrap wa-pricing">
          <fieldset className="plan-pick wa-interval">
            <legend>{c.intervalLabel}</legend>
            <input type="radio" name="wa-interval" id="wa-month" defaultChecked />
            <label htmlFor="wa-month">{c.monthly}</label>
            <input type="radio" name="wa-interval" id="wa-year" />
            <label htmlFor="wa-year">{c.yearly}</label>
          </fieldset>
          <fieldset className="plan-pick wa-pick">
            <legend>{c.pickLabel}</legend>
            {WHATSAPP_MONTHLY_PACKAGES.map(p => (
              <Fragment key={p.id}>
                <input
                  type="radio"
                  name="wa-plan-pick"
                  id={`wa-pick-${p.id}`}
                  defaultChecked={p.id === 'growth'}
                />
                <label htmlFor={`wa-pick-${p.id}`}>
                  {c.names[p.id as WhatsAppBasePackageId].short}
                </label>
              </Fragment>
            ))}
          </fieldset>
          <ul className="plans wa-plans">
            {WHATSAPP_MONTHLY_PACKAGES.map(p => {
              const n = c.names[p.id as WhatsAppBasePackageId];
              const included = p.id === 'store-included';
              return (
                <li key={p.id} className="plan" data-plan={p.id}>
                  <h3>{n.name}</h3>
                  <p className="muted plan-tag">{n.tag}</p>
                  {included ? (
                    <p className="price price-text">{c.includedLabel}</p>
                  ) : (
                    <p className="price">
                      <span className="wa-m">{egp(locale, p.priceMinor / 100)}</span>
                      <span className="wa-y">
                        {egp(
                          locale,
                          whatsappYearlyOf(p.id as WhatsAppBasePackageId).priceMinor / 100
                        )}
                      </span>
                      <span className="per wa-m"> {c.perMonth}</span>
                      <span className="per wa-y"> {c.perYear}</span>
                    </p>
                  )}
                  <ul className="plan-features">
                    {packageLines(locale, p).map(f => (
                      <li key={f}>{f}</li>
                    ))}
                  </ul>
                  {included ? (
                    <PageLink
                      href={`${HOME[locale]}#pricing`}
                      className="btn btn-ghost"
                      data-plan-cta={p.id}
                    >
                      {c.ctaIncluded}
                    </PageLink>
                  ) : (
                    // one link per billing period: the switch is CSS only, and the message names the package as chosen
                    ([p, whatsappYearlyOf(p.id as WhatsAppBasePackageId)] as const).map((pk, i) => {
                      const go = chatStart(locale, pk.id as PaidPackageId);
                      return (
                        <span key={pk.id} className={i ? 'wa-y' : 'wa-m'}>
                          <SiteLink
                            href={go.href}
                            locale={locale}
                            className={`btn ${p.id === 'growth' ? 'btn-primary' : 'btn-ghost'}`}
                            data-plan-cta={pk.id}
                          >
                            {go.label}
                          </SiteLink>
                        </span>
                      );
                    })
                  )}
                </li>
              );
            })}
          </ul>
        </Reveal>
        <p className="muted small">{c.saveNote(WHATSAPP_YEARLY_SAVING_PCT)}</p>
        <p className="muted small wa-meta-note">{c.metaNote}</p>
      </div>
    </section>
  );
}

/** The Ebda Chat product page: /whatsapp (Arabic, default) and /en/whatsapp. Facts: lib/whatsapp-page.ts. */
export function WhatsAppPage({ locale }: { locale: Locale }) {
  const p = WHATSAPP_PAGE[locale];
  const start = chatStart(locale);
  const help = `https://${BRAND.domains.help}/${locale === 'ar' ? '' : 'en/'}`;
  return (
    <>
      <a href="#main" className="skip">
        {COPY[locale].skip}
      </a>
      <JsonLd data={whatsappJsonLd(locale, p.faq)} />
      <Header locale={locale} page="whatsapp" />
      <main id="main">
        <section className="hero ebda-hero-night ebda-tech band-dark" aria-labelledby="hero-h">
          <div className="wrap hero-inner">
            <div className="hero-copy">
              <h1 id="hero-h">{p.h1}</h1>
              <p className="hero-sub">{p.lead}</p>
              <p className="actions">
                <SiteLink href={start.href} locale={locale} className="btn btn-primary btn-lg">
                  {start.label}
                </SiteLink>
              </p>
              <dl className="facts">
                <div>
                  <dt>
                    {p.facts.from} {egp(locale, FROM_MINOR / 100)}
                  </dt>
                  <dd>{p.facts.perMonth}</dd>
                </div>
                {[p.facts.account, p.facts.langs].map(([n, l]) => (
                  <div key={n}>
                    <dt>{n}</dt>
                    <dd>{l}</dd>
                  </div>
                ))}
              </dl>
            </div>
            <div className="ebda-hero-visual chat-visual">
              <div className="ebda-screen" role="img" aria-label={p.screen.label}>
                <div aria-hidden="true">
                  <div className="ebda-screen-card chat-card">
                    <p className="ebda-screen-title">{p.screen.title}</p>
                    <p className="chat-q">{p.screen.q1}</p>
                    <div className="chat-a">
                      <p>{p.screen.a1}</p>
                      <Figures rows={p.screen.rows} />
                    </div>
                    <p className="chat-q">{p.screen.q2}</p>
                    <p className="chat-a">{p.screen.a2}</p>
                  </div>
                </div>
                <p className="adm-note">{p.screen.note}</p>
              </div>
            </div>
          </div>
        </section>
        <HeroHeaderTone />

        <section className="section" aria-labelledby="chat-ask-h" id="features">
          <div className="wrap">
            <h2 id="chat-ask-h">{p.askH}</h2>
            <ul className="ebda-rules">
              {p.ask.map(i => (
                <li key={i.q}>
                  <h3>{i.q}</h3>
                  <p>{i.a}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="section band-dark" aria-labelledby="chat-coupon-h">
          <div className="wrap ai-grid">
            <div className="ai-text">
              <h2 id="chat-coupon-h">{p.coupon.h}</h2>
              <p className="lead">{p.coupon.p}</p>
            </div>
            <div className="ebda-screen" role="img" aria-label={p.coupon.label}>
              <div aria-hidden="true">
                <div className="ebda-screen-card chat-card">
                  <p className="chat-q">{p.coupon.q}</p>
                  <div className="chat-confirm">
                    <p className="ebda-screen-title">{p.coupon.title}</p>
                    <Figures rows={p.coupon.rows} />
                    <p className="ebda-screen-bar">
                      <span className="ebda-screen-btn ebda-screen-btn-main">{p.coupon.yes}</span>
                      <span className="ebda-screen-btn">{p.coupon.no}</span>
                    </p>
                  </div>
                </div>
              </div>
              <p className="adm-note">{p.coupon.note}</p>
            </div>
          </div>
        </section>

        <section className="section" aria-labelledby="wa-account-h">
          <div className="wrap">
            <h2 id="wa-account-h">{p.accountH}</h2>
            <ul className="ebda-rules">
              {p.account.map(i => (
                <li key={i.t}>
                  <h3>{i.t}</h3>
                  <p>{i.p}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <Pricing locale={locale} />

        <section className="section faq-section" aria-labelledby="wa-faq-h" id="faq">
          <div className="wrap">
            <h2 id="wa-faq-h">{p.faqH}</h2>
            <div className="faq-col">
              <div className="faq">
                {p.faq.map(i => (
                  <details key={i.q}>
                    <summary>{i.q}</summary>
                    <p>{i.a}</p>
                  </details>
                ))}
              </div>
            </div>
          </div>
        </section>

        <section className="section closing" aria-labelledby="wa-close-h">
          <div className="wrap">
            <h2 id="wa-close-h">{p.closeH}</h2>
            <p className="lead">{CHAT_SELF_START ? p.closeP : p.closePMessage}</p>
            <p className="actions">
              <SiteLink href={start.href} locale={locale} className="btn btn-primary btn-lg">
                {start.label}
              </SiteLink>
            </p>
            <p className="close-login">
              <SiteLink href={help} locale={locale}>
                {p.helpLink}
              </SiteLink>
            </p>
          </div>
        </section>
      </main>
      <StickyCta label={start.label} locale={locale} href={start.href} />
      <Footer locale={locale} page="whatsapp" />
    </>
  );
}
