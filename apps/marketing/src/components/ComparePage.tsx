import '@/app/compare.css';
import { SiteLink } from './SiteLink';
import { PageLink } from './PageLink';
import {
  COMPARE_HUB,
  CHECKED_ON,
  CHECKED_ON_AR,
  COMPARE,
  COMPARE_AS_OF,
  COMPARE_AS_OF_AR,
  COMPARE_PAGE,
  compareRows,
  type ResolvedRow,
} from '../lib/compare';
import { COMING_LABEL } from '../lib/capability-registry';
import { COPY } from '../lib/content';
import { jsonLd } from '../lib/seo';
import { SIGNUP_URL, pagePath, type CompareSlug, type Locale } from '../lib/site';
import { Footer } from './Footer';
import { Header } from './Header';
import { JsonLd } from './JsonLd';
import { SetupHelp } from './SetupHelp';

function Table({
  locale,
  slug,
  rows,
  heading,
  id,
}: {
  locale: Locale;
  slug: CompareSlug;
  rows: readonly ResolvedRow[];
  heading: string;
  id: string;
}) {
  const def = COMPARE[slug];
  const k = COMPARE_PAGE[locale];
  return (
    <section className="page-sec" aria-labelledby={id}>
      <h2 id={id}>{heading}</h2>
      <div className="cmp-wrap">
        <table className="cmp">
          <caption>{heading}</caption>
          <thead>
            <tr>
              <th scope="col">{k.colWhat}</th>
              <th scope="col">{k.colEbda}</th>
              <th scope="col">{def[locale].name}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(r => {
              const cell = def.cells[r.id];
              return (
                <tr key={r.id} data-verdict={cell.v}>
                  <th scope="row">{r.label[locale]}</th>
                  <td data-label={k.colEbda}>
                    {r.soon && <span className="cap-badge">{COMING_LABEL[locale]}</span>}
                    {r.ebda[locale]}
                  </td>
                  <td data-label={def[locale].name}>
                    {cell.text[locale]}
                    {cell.v !== 'even' && (
                      <span className="cmp-verdict"> · {k.verdict[cell.v]}</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function ComparePage({ locale, slug }: { locale: Locale; slug: CompareSlug }) {
  const d = COMPARE[slug][locale];
  const k = COMPARE_PAGE[locale];
  const rows = compareRows();
  const sources = COMPARE[slug].sources;
  // Dated figures exist only for vendors whose public pages were read (CHECKED_ON); the rest carry the page date.
  const ar = locale === 'ar';
  const updated = sources
    ? ar
      ? CHECKED_ON_AR
      : CHECKED_ON
    : ar
      ? COMPARE_AS_OF_AR
      : COMPARE_AS_OF;
  return (
    <>
      <a href="#main" className="skip">
        {COPY[locale].skip}
      </a>
      <JsonLd data={jsonLd(locale, [])} />
      <Header locale={locale} page={`compare/${slug}`} />
      <main id="main" className="wrap page">
        <header className="page-head cmp-head">
          <h1>{d.h1}</h1>
          <p className="lead">{d.intro}</p>
        </header>
        <section className="page-sec choose cmp-box" aria-label={d.h1}>
          <div className="cmp-box-ebda">
            <h2>{d.chooseEbdaH}</h2>
            <ul className="more-list">
              {d.chooseEbda.map(t => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </div>
          <div>
            <h2>{d.chooseThemH}</h2>
            <ul className="more-list">
              {d.chooseThem.map(t => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </div>
        </section>
        <p className="muted small cmp-updated">
          {k.updated}: <time>{updated}</time>
          {sources && (
            <>
              {' · '}
              {k.sourcesH}{' '}
              {sources.map((src, i) => (
                <span key={src.href}>
                  {i > 0 && ' · '}
                  <SiteLink href={src.href} locale={locale}>
                    {src.name}
                  </SiteLink>
                </span>
              ))}
            </>
          )}
        </p>
        <Table locale={locale} slug={slug} rows={rows.strength} heading={k.strongH} id="strong-h" />
        <Table locale={locale} slug={slug} rows={rows.gap} heading={k.gapH} id="gap-h" />
        <p className="muted small">{k.evenNote}</p>
        <p className="muted small">{k.verify}</p>
        <p className="actions">
          <SiteLink href={SIGNUP_URL} locale={locale} className="btn btn-primary btn-lg">
            {k.cta}
          </SiteLink>
          <PageLink href={pagePath(locale, 'features')} className="btn btn-ghost btn-lg">
            {k.allFeatures}
          </PageLink>
          <PageLink href={pagePath(locale, 'compare')} className="btn btn-ghost btn-lg">
            {COMPARE_HUB[locale].title}
          </PageLink>
        </p>
        <SetupHelp locale={locale} place={`compare/${slug}`} />
      </main>
      <div className="cmp-sticky">
        <SiteLink href={SIGNUP_URL} locale={locale} className="btn btn-primary btn-lg">
          {k.cta}
        </SiteLink>
      </div>
      <Footer locale={locale} />
    </>
  );
}
