import '@/app/compare.css';
import { SiteLink } from './SiteLink';
import { PageLink } from './PageLink';
import { COMPARE, COMPARE_HUB } from '../lib/compare';
import { COPY } from '../lib/content';
import { jsonLd } from '../lib/seo';
import { COMPARE_SLUGS, SIGNUP_URL, pagePath, type Locale } from '../lib/site';
import { Footer } from './Footer';
import { Header } from './Header';
import { JsonLd } from './JsonLd';
import { SetupHelp } from './SetupHelp';

/** /compare: the one place the comparisons are listed (Ruling COMPARE-OFF-MAIN-1). Reached from the quiet link at the bottom of /features. */
export function CompareHub({ locale }: { locale: Locale }) {
  const k = COMPARE_HUB[locale];
  return (
    <>
      <a href="#main" className="skip">
        {COPY[locale].skip}
      </a>
      <JsonLd data={jsonLd(locale, [])} />
      <Header locale={locale} page="compare" />
      <main id="main" className="wrap page">
        <header className="page-head cmp-head">
          <h1>{k.h1}</h1>
          <p className="lead">{k.lead}</p>
        </header>
        <section className="page-sec" aria-label={k.h1}>
          <ul className="cmp-links">
            {COMPARE_SLUGS.map(slug => (
              <li key={slug}>
                <PageLink href={pagePath(locale, `compare/${slug}`)}>
                  {COMPARE[slug][locale].linkText}
                </PageLink>
              </li>
            ))}
          </ul>
        </section>
        <p className="actions">
          <SiteLink href={SIGNUP_URL} locale={locale} className="btn btn-primary btn-lg">
            {k.cta}
          </SiteLink>
          <PageLink href={pagePath(locale, 'features')} className="btn btn-ghost btn-lg">
            {k.allFeatures}
          </PageLink>
        </p>
        <SetupHelp locale={locale} place="compare" />
      </main>
      <Footer locale={locale} page="compare" />
    </>
  );
}
