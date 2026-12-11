import '@/app/not-found.css';
import { BRAND } from '@ebda/shared/brand';
import { NOT_FOUND, sourcesAttr } from '../lib/not-found-copy';
import { demoLookUrl, type Locale } from '../lib/site';
import { Phone } from './Devices';
import { Footer } from './Footer';
import { Header } from './Header';
import { SiteLink } from './SiteLink';

/**
 * The 404 page in ONE language: menu, buttons, text and footer. Each language is its own file in the export (out/404.html and
 * out/en/404.html); the Worker serves the nearest one above the missing address, so nothing is swapped in the browser.
 */
export function NotFoundPage({ locale }: { locale: Locale }) {
  const c = NOT_FOUND[locale];
  return (
    <>
      <Header locale={locale} offHome />
      <main id="main" className="wrap not-found">
        <div className="nf-body">
          <div className="nf-main">
            <h1>{c.line}</h1>
            <p className="lead">{c.hint}</p>
            <form
              className="search nf-search"
              role="search"
              action={`https://${BRAND.domains.help}${locale === 'ar' ? '' : '/en'}/search/`}
              method="get"
              data-sources={sourcesAttr(locale)}
            >
              <label className="sr-only" htmlFor="nf-q">
                {c.searchLabel}
              </label>
              <input
                id="nf-q"
                name="q"
                type="search"
                placeholder={c.searchPlaceholder}
                autoComplete="off"
                enterKeyHint="search"
              />
              <button type="submit">{c.searchButton}</button>
            </form>
          </div>
          <nav className="nf-map" aria-label={c.mapLabel}>
            {c.groups.map(g => (
              <div key={g.title}>
                <h2>{g.title}</h2>
                <ul>
                  {g.links.map(l => (
                    <li key={l.label}>
                      <SiteLink href={l.href} locale={locale}>
                        {l.label}
                      </SiteLink>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
          <SiteLink
            className="nf-phone"
            href={demoLookUrl('souq', 'catalogue', locale)}
            locale={locale}
            aria-label={c.phoneCaption}
          >
            <Phone className="nf-phone-frame">
              <picture>
                <source srcSet="/devices/dahab-story-4-900.avif" type="image/avif" />
                <source srcSet="/devices/dahab-story-4-900.webp" type="image/webp" />
                <img
                  src="/devices/dahab-story-4-900.webp"
                  alt=""
                  width={900}
                  height={1930}
                  loading="lazy"
                />
              </picture>
            </Phone>
            <span>{c.phoneCaption}</span>
          </SiteLink>
        </div>
      </main>
      <Footer locale={locale} offHome />
    </>
  );
}
