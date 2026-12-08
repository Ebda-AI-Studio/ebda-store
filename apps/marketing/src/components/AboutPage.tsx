import '@/app/about.css';
import { PageLink } from './PageLink';
import {
  BRAND,
  BRAND_SECURITY_EMAIL,
  FOUNDER_TEXT,
  siteNavProducts,
  whatsappDisplay,
} from '@ebda/shared/brand';
import { formatLegalDate } from '@ebda/shared/legal';
import { COPY } from '../lib/content';
import { pagePath, type Locale } from '../lib/site';
import { Footer } from './Footer';
import { Header } from './Header';
import { ServicesGrid } from './ServicesGrid';
import { OfficeBlock } from './OfficeBlock';
import { SiteLink } from './SiteLink';
import { JsonLd } from './JsonLd';
import { studioJsonLd } from '../lib/seo';
import { questionUrl } from '../lib/setup-help';

/**
 * The About page, a STUDIO page: what Ebda AI Studio is (an Egyptian studio for AI and software), what
 * it does, its two products, the doorway story, how it works, how to reach it, and one small legal-entity line. Only facts
 * the brand module and the product pages hold, and the founder in his own words (FOUNDER_TEXT): no team, funding or numbers. Each section carries a gold hairline
 * under its heading; no ornament (Ruling BRAND-TECH-1).
 */
export function AboutPage({ locale }: { locale: Locale }) {
  const c = COPY[locale];
  const p = c.aboutPage;
  const products = siteNavProducts(locale);
  const founder = FOUNDER_TEXT[locale];
  return (
    <>
      <JsonLd data={studioJsonLd(locale)} />
      <Header locale={locale} page="about" />
      <main id="main" className="ab">
        <header className="wrap ab-hero">
          <h1>{p.title}</h1>
          <p className="ab-lead">{p.lead}</p>
          <p className="ab-founded muted">
            {p.foundedLabel}{' '}
            <time dateTime={BRAND.company.foundedOn}>
              {formatLegalDate(BRAND.company.foundedOn, locale)}
            </time>
          </p>
          <p className="about-line" lang={locale}>
            {p.brandLine}
          </p>
        </header>

        <section className="ab-sec" aria-labelledby="ab-founder-h" data-founder="">
          <div className="wrap ab-founder">
            <picture>
              <source type="image/avif" srcSet="/founder/founder-640.avif" />
              <source type="image/webp" srcSet="/founder/founder-640.webp" />
              <img
                src="/founder/founder-640.jpg"
                alt={founder.alt}
                width={640}
                height={800}
                decoding="async"
              />
            </picture>
            <div className="ab-story">
              <h2 className="ab-h2" id="ab-founder-h">
                {founder.name}
              </h2>
              <p className="muted">{founder.role}</p>
              <p>{founder.text}</p>
              <p>
                <SiteLink
                  href={questionUrl(locale, 'about')}
                  locale={locale}
                  className="btn btn-ghost"
                >
                  {founder.link}
                </SiteLink>
              </p>
            </div>
          </div>
        </section>

        <section className="ab-sec" aria-labelledby="ab-do-h">
          <div className="wrap">
            <h2 className="ab-h2" id="ab-do-h">
              {p.doH}
            </h2>
            <ServicesGrid locale={locale} />
          </div>
        </section>

        <section className="ab-sec" aria-labelledby="ab-products-h">
          <div className="wrap">
            <h2 className="ab-h2" id="ab-products-h">
              {p.productsH}
            </h2>
            <ul className="ab-grid ab-grid-2">
              {products.map(pr => (
                <li key={pr.id} className="ab-card">
                  <h3>{pr.label}</h3>
                  <p>{pr.blurb}</p>
                  <PageLink href={pr.path!} className="btn btn-ghost">
                    {p.productCta} {pr.label}
                  </PageLink>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="ab-sec" aria-labelledby="about-story-h">
          <div className="wrap ab-story">
            <h2 className="ab-h2" id="about-story-h">
              {p.storyH}
            </h2>
            {c.about.paras.map(t => (
              <p key={t}>{t}</p>
            ))}
            <p className="ab-close">
              <span lang="ar">{c.about.close}</span>
              {c.about.closeGloss ? (
                <span className="ab-close-gloss"> {c.about.closeGloss}</span>
              ) : null}
            </p>
          </div>
        </section>

        <section className="ab-sec" aria-labelledby="ab-how-h">
          <div className="wrap">
            <h2 className="ab-h2" id="ab-how-h">
              {p.howH}
            </h2>
            <ul className="ab-grid ab-grid-4">
              {p.howItems.map(i => (
                <li key={i.t}>
                  <h3>{i.t}</h3>
                  <p>{i.d}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="ab-sec" aria-labelledby="about-contact-h">
          <div className="wrap ab-story">
            <h2 className="ab-h2" id="about-contact-h">
              {p.contactH}
            </h2>
            <p className="ab-reach">
              <a href={`mailto:${BRAND.supportEmail}`}>{BRAND.supportEmail}</a>
              <a href={`mailto:${BRAND_SECURITY_EMAIL}`}>{BRAND_SECURITY_EMAIL}</a>
              <SiteLink href={questionUrl(locale, 'about')} locale={locale} dir="ltr">
                {/* the number never breaks over two lines */}
                {whatsappDisplay().replace(/ /g, ' ')}
              </SiteLink>
            </p>
            <OfficeBlock locale={locale} />
            <p>
              <PageLink href={pagePath(locale, 'contact')} className="btn btn-primary">
                {p.talkCta}
              </PageLink>
            </p>
            <p className="muted">{p.contactHelp}</p>
            <p className="ab-reach">
              <SiteLink
                href={`https://${BRAND.domains.help}${locale === 'en' ? '/en/' : '/'}`}
                locale={locale}
              >
                {c.contactPage.helpLink}
              </SiteLink>
            </p>
          </div>
        </section>

        <p className="wrap ab-legal muted small">
          {p.legalLabel}: {locale === 'ar' ? BRAND.company.legalNameAr : BRAND.company.legalNameEn}
          {' · '}
          <PageLink href={pagePath(locale, 'legal')}>{p.legalLink}</PageLink>
        </p>
      </main>
      <Footer locale={locale} page="about" />
    </>
  );
}
