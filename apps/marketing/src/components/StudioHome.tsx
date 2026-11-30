import { heroSavingAr, heroSavingEn } from '../lib/positioning';
import { PageLink } from './PageLink';
import { BRAND, SITE_NAV_ICONS, type SiteNavProductId } from '@ebda/shared/brand';
import { COPY } from '../lib/content';
import { STUDIO_HOME } from '../lib/studio-home';
import { SIGNUP_URL, STORE_HOME, pagePath, type Locale } from '../lib/site';
import { WHATSAPP_APP_URL } from '../lib/whatsapp-page';
import { studioJsonLd } from '../lib/seo';
import { comingSoonItems, comingSoonLabels } from '../lib/coming-soon';
import { serviceLinesPublished } from '../lib/service-lines';
import { HOME_SERVICES } from '../lib/services-page';
import { Footer } from './Footer';
import { Header } from './Header';
import { ServicesGrid } from './ServicesGrid';
import { JsonLd } from './JsonLd';
import { SiteLink } from './SiteLink';

function Icon({ id, mirror = false }: { id: SiteNavProductId; mirror?: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="28"
      height="28"
      aria-hidden="true"
      focusable="false"
      style={mirror ? { transform: 'scaleX(-1)' } : undefined}
    >
      {SITE_NAV_ICONS[id].map(p => (
        <path
          key={p.d}
          d={p.d}
          fill={p.fill ? 'currentColor' : 'none'}
          stroke={p.fill ? undefined : 'currentColor'}
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
    </svg>
  );
}

/**
 * The Ebda AI Studio home (`/`, `/en`), Rulings MKT-HOME-1 and BRAND-TECH-1: a tech-ground hero (near-black, hairline grid, gold glow),
 * Ebda Store and Ebda Chat as two cards, then plain light sections. All text is DOM. The Store landing itself lives at /store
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
              <p className="sh-eyebrow">{c.eyebrow}</p>
              <h1 id="sh-h1">{c.h1}</h1>
              <p className="sh-lead">{c.lead}</p>
            </header>
            <ul className="sh-windows">
              <li className="sh-win" data-win="store">
                <div className="sh-win-in">
                  <h2>
                    <Icon id="store" />
                    {store}
                  </h2>
                  <p className="sh-win-p">{c.store.blurb}</p>
                  <p className="sh-win-saving">
                    {rtl ? heroSavingAr(BRAND.product.nameAr) : heroSavingEn()}
                  </p>
                  <p className="actions">
                    <SiteLink href={SIGNUP_URL} locale={locale} className="btn btn-primary btn-lg">
                      {c.store.cta}
                    </SiteLink>
                    <PageLink href={STORE_HOME[locale]} className="btn btn-ghost btn-lg">
                      {c.store.more}
                    </PageLink>
                  </p>
                </div>
              </li>
              <li className="sh-win" data-win="chat">
                <div className="sh-win-in">
                  <h2>
                    <Icon id="whatsapp" mirror={rtl} />
                    {chat}
                  </h2>
                  <p className="sh-win-p">{c.chat.blurb}</p>
                  <p className="actions">
                    <SiteLink
                      href={WHATSAPP_APP_URL}
                      locale={locale}
                      className="btn btn-primary btn-lg"
                    >
                      {c.chat.cta}
                    </SiteLink>
                    <PageLink href={pagePath(locale, 'whatsapp')} className="btn btn-ghost btn-lg">
                      {c.chat.more}
                    </PageLink>
                  </p>
                </div>
              </li>
            </ul>
          </div>
        </section>

        <section className="sh-sec" aria-labelledby="sh-does-h" id="studio">
          <div className="wrap sh-grid">
            <h2 className="sh-label" id="sh-does-h">
              {c.does.label}
            </h2>
            <div className="sh-body">
              <p className="sh-statement">{c.does.statement}</p>
              <ServicesGrid locale={locale} />
            </div>
          </div>
        </section>

        {serviceLinesPublished() && (
          <section className="sh-sec sh-ground" aria-labelledby="sh-ground-h" id="on-the-ground">
            <div className="wrap sh-grid">
              <h2 className="sh-label" id="sh-ground-h">
                {HOME_SERVICES[locale].h}
              </h2>
              <div className="sh-body">
                <p className="sh-statement">{HOME_SERVICES[locale].p}</p>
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

        <section className="sh-sec" aria-labelledby="sh-products-h" id="products">
          <div className="wrap sh-grid">
            <h2 className="sh-label" id="sh-products-h">
              {c.products.label}
            </h2>
            <ul className="sh-body sh-rows">
              <li>
                <h3>{store}</h3>
                <p>{c.store.blurb}</p>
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
              {comingSoonItems(locale).map(it => (
                <li key={it.id} className="sh-soon" data-coming-soon={it.id}>
                  <h3>
                    {it.name} <span className="sh-badge">{comingSoonLabels(locale).label}</span>
                  </h3>
                  <p>{it.blurb}</p>
                  {it.facts.length > 0 && (
                    <ul className="sh-facts">
                      {it.facts.map(t => (
                        <li key={t}>{t}</li>
                      ))}
                    </ul>
                  )}
                  <p className="actions">
                    <PageLink
                      href={`${pagePath(locale, 'contact')}/?topic=products#form`}
                      className="btn btn-ghost"
                    >
                      {comingSoonLabels(locale).notify}
                      <span className="sv-card-sr"> — {it.name}</span>
                    </PageLink>
                  </p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="sh-sec" aria-labelledby="sh-steps-h" id="start">
          <div className="wrap sh-grid">
            <h2 className="sh-label" id="sh-steps-h">
              {c.steps.label}
            </h2>
            <div className="sh-body">
              <p className="sh-statement">{c.steps.h}</p>
              <ol className="sh-steps">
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
          </div>
        </section>

        <section className="sh-sec sh-last" aria-labelledby="sh-trust-h" id="trust">
          <div className="wrap sh-grid">
            <h2 className="sh-label" id="sh-trust-h">
              {c.trust.label}
            </h2>
            <div className="sh-body">
              <p className="sh-statement">{c.trust.h}</p>
              <ul className="sh-trio">
                {c.trust.items.map(i => (
                  <li key={i.h}>
                    <h3>{i.h}</h3>
                    <p>{i.p}</p>
                  </li>
                ))}
              </ul>
              <p className="actions">
                <PageLink href={pagePath(locale, 'contact')} className="btn btn-primary btn-lg">
                  {c.trust.contactCta}
                </PageLink>
                <PageLink href={pagePath(locale, 'terms')} className="btn btn-ghost btn-lg">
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
