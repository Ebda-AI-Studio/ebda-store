import { heroSavingAr, heroSavingEn } from '../lib/positioning';
import { PageLink } from './PageLink';
import { BRAND } from '@ebda/shared/brand';
import { COPY } from '../lib/content';
import { STUDIO_HOME } from '../lib/studio-home';
import { SIGNUP_URL, STORE_HOME, pagePath, type Locale } from '../lib/site';
import { studioJsonLd } from '../lib/seo';
import { comingSoonItems, comingSoonLabels } from '../lib/coming-soon';
import { serviceLinesPublished } from '../lib/service-lines';
import { HOME_SERVICES } from '../lib/services-page';
import { Footer } from './Footer';
import { Header } from './Header';
import { ServicesGrid } from './ServicesGrid';
import { AiAtWork } from './AiAtWork';
import { Journey } from './Journey';
import { studioJourney } from '../lib/studio-journey';
import { JsonLd } from './JsonLd';
import { SiteLink } from './SiteLink';

/**
 * The Ebda AI Studio home (`/`, `/en`), Rulings MKT-HOME-1 and BRAND-TECH-1: a flat cream hero with a real storefront crop,
 * the "Ebda AI at work" night band, hairline product rows, then plain cream sections (MKT-DESIGN-V2). All text is DOM. The Store landing itself lives at /store
 * (Ruling MKT-STORE-FROZEN-1); `hash-forward.js` forwards old `/#pricing` links.
 */
export function StudioHomePage({ locale }: { locale: Locale }) {
  const c = STUDIO_HOME[locale];
  const rtl = locale === 'ar';
  const store = rtl ? BRAND.product.nameAr : BRAND.product.nameEn;
  const chat = rtl ? BRAND.productWhatsapp.nameAr : BRAND.productWhatsapp.nameEn;
  // Western digits in every locale (Ruling DIGITS-1).
  const num = (n: number) => ['01', '02', '03'][n];
  return (
    <>
      <a href="#main" className="skip">
        {COPY[locale].skip}
      </a>
      <JsonLd data={studioJsonLd(locale)} />
      <Header locale={locale} page="" />
      <main id="main" className="studio-home">
        <section className="sh-hero" aria-labelledby="sh-h1">
          <div className="wrap sh-hero-in">
            <header className="sh-head">
              <h1 id="sh-h1">{c.h1}</h1>
              <p className="sh-lead">{c.lead}</p>
              <p className="actions sh-actions">
                <SiteLink href={SIGNUP_URL} locale={locale} className="btn btn-primary btn-lg">
                  {c.store.cta}
                </SiteLink>
                <PageLink href={pagePath(locale, 'whatsapp')} className="sh-textlink">
                  {c.heroChat}
                </PageLink>
              </p>
              <dl className="sh-facts-strip">
                {c.facts.map(f => (
                  <div key={f.v}>
                    {f.k ? (
                      <>
                        <dt>{f.k}</dt>
                        <dd>{f.v}</dd>
                      </>
                    ) : (
                      <dt className="sh-fact-text">{f.v}</dt>
                    )}
                  </div>
                ))}
              </dl>
            </header>
            <div className="sh-journey">
              <Journey {...studioJourney(locale)} />
            </div>
          </div>
        </section>

        <section className="band-dark sh-ai" aria-labelledby="sh-ai-h" id="ai">
          <div className="wrap sh-ai-in">
            <div>
              <h2 id="sh-ai-h">{c.ai.h}</h2>
              <p>{c.ai.p}</p>
            </div>
            <AiAtWork locale={locale} />
          </div>
        </section>

        <section className="sh-sec" aria-labelledby="sh-products-h" id="products">
          <div className="wrap sh-grid">
            <h2 className="sh-h2" id="sh-products-h">
              {c.products.h}
            </h2>
            <ul className="sh-body sh-rows">
              <li>
                <h3>{store}</h3>
                <p>{c.store.blurb}</p>
                <p className="sh-win-saving">
                  {rtl ? heroSavingAr(BRAND.product.nameAr) : heroSavingEn()}
                </p>
                <ul className="sh-facts">
                  {c.products.storeFacts.map(t => (
                    <li key={t}>{t}</li>
                  ))}
                </ul>
                <p className="actions">
                  <PageLink href={STORE_HOME[locale]} className="btn btn-ghost">
                    {c.store.more}
                  </PageLink>
                </p>
              </li>
              <li>
                <h3>{chat}</h3>
                <p>{c.chat.blurb}</p>
                <ul className="sh-facts">
                  {c.products.chatFacts.map(t => (
                    <li key={t}>{t}</li>
                  ))}
                </ul>
                <p className="actions">
                  <PageLink href={pagePath(locale, 'whatsapp')} className="btn btn-ghost">
                    {c.chat.more}
                  </PageLink>
                </p>
              </li>
              {comingSoonItems(locale).length > 0 && (
                <li className="sh-soon" data-coming-soon="row">
                  <h3>
                    {comingSoonItems(locale)
                      .map(it => it.name)
                      .join(' · ')}{' '}
                    <span className="sh-badge">{comingSoonLabels(locale).label}</span>
                  </h3>
                  <p className="actions">
                    <PageLink
                      href={`${pagePath(locale, 'contact')}/?topic=products#form`}
                      className="sh-textlink"
                    >
                      {comingSoonLabels(locale).notify}
                    </PageLink>
                  </p>
                </li>
              )}
            </ul>
          </div>
        </section>

        <section className="sh-sec" aria-labelledby="sh-does-h" id="studio">
          <div className="wrap sh-grid">
            <h2 className="sh-h2" id="sh-does-h">
              {c.does.statement}
            </h2>
            <div className="sh-body">
              <ServicesGrid locale={locale} plain />
            </div>
          </div>
        </section>

        {serviceLinesPublished() && (
          <section className="sh-sec" aria-labelledby="sh-ground-h" id="on-the-ground">
            <div className="wrap sh-grid">
              <h2 className="sh-h2" id="sh-ground-h">
                {HOME_SERVICES[locale].h}
              </h2>
              <div className="sh-body">
                <p className="sh-lead">{HOME_SERVICES[locale].p}</p>
                <p className="actions">
                  <PageLink
                    href={`${pagePath(locale, 'services')}/`}
                    className="btn btn-ghost btn-lg"
                  >
                    {HOME_SERVICES[locale].cta}
                  </PageLink>
                </p>
              </div>
            </div>
          </section>
        )}

        <section className="sh-sec" aria-labelledby="sh-steps-h" id="start">
          <div className="wrap sh-grid">
            <h2 className="sh-h2" id="sh-steps-h">
              {c.steps.h}
            </h2>
            <ol className="sh-body sh-cols sh-steps">
              {c.steps.items.map((i, n) => (
                <li key={i.h}>
                  <span className="sh-no" aria-hidden="true">
                    {num(n)}
                  </span>
                  <h3>{i.h}</h3>
                  <p>{i.p}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className="sh-sec sh-last" aria-labelledby="sh-trust-h" id="trust">
          <div className="wrap sh-grid">
            <h2 className="sh-h2" id="sh-trust-h">
              {c.trust.h}
            </h2>
            <div className="sh-body">
              <ul className="sh-cols">
                {c.trust.items.map(i => (
                  <li key={i.h}>
                    <h3>{i.h}</h3>
                    <p>{i.p}</p>
                  </li>
                ))}
              </ul>
              <p className="actions">
                <PageLink href={pagePath(locale, 'contact')} className="btn btn-ghost btn-lg">
                  {c.trust.contactCta}
                </PageLink>
                <PageLink href={pagePath(locale, 'terms')} className="sh-textlink">
                  {c.trust.legalLabel}
                </PageLink>
              </p>
              <p className="muted small">{c.account}</p>
            </div>
          </div>
        </section>
      </main>
      <Footer locale={locale} page="" />
      <script src="/hash-forward.js" defer />
    </>
  );
}
