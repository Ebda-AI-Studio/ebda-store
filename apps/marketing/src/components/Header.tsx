import { PageLink } from './PageLink';
import {
  BRAND,
  productBar,
  siteNavCta,
  siteNavLabels,
  siteNavLogin,
  siteNavBar,
  siteNavProducts,
  siteNavResources,
  siteNavStudio,
  studioHomeLink,
  type NavLink,
} from '@ebda/shared/brand';
import { COPY } from '../lib/content';
import { NOT_FOUND, sourcesAttr } from '../lib/not-found-copy';
import { questionUrl } from '../lib/setup-help';
import { NavBehavior } from './NavBehavior';
import { SiteLink } from './SiteLink';
import { WhatsApp } from './WhatsApp';
import { HeaderSearch } from './HeaderSearch';
import { productOfPage, pagePath, type Locale, type PageSlug } from '../lib/site';

type Page = PageSlug;

/**
 * One link of the shared nav data (packages/shared/src/brand): a marketing page routes client-side through PageLink (a file path such as security.txt is a plain anchor),
 * everything else (help, docs, status, the apps) is a plain anchor. Product-app links stay in the same tab.
 */
function NavA({
  l,
  locale,
  current = false,
  section = false,
  className,
}: {
  l: NavLink;
  locale: Locale;
  /** This link is the page itself. */
  current?: boolean;
  /** This link is the product the page belongs to. */
  section?: boolean;
  className?: string;
}) {
  const aria = current || section ? ({ 'aria-current': current ? 'page' : 'true' } as const) : {};
  return l.path ? (
    <PageLink href={l.path} className={className} {...aria}>
      {l.label}
    </PageLink>
  ) : (
    <SiteLink href={l.href} locale={locale} className={className} {...aria}>
      {l.label}
    </SiteLink>
  );
}

/**
 * The ONE header (public sites audit 2026-11-03, section 4; slimmed 2026-11-30, Ruling MKT-1130-NAV-1): the studio bar on every page
 * (wordmark to the studio home, then Products first, Resources, Studio (About, Contact), search, language, Log in and ONE primary
 * action, "Open your store") and, only on a product page, the product bar under it. Its data is the brand module's (`siteNav*`,
 * `productBar`), the same that docs, help and status render. `offHome` is the 404: its WhatsApp message says "from the site", not "from the home page".
 *
 * On an Ebda Store page the header's own CTA is the Store action, so the product bar carries no second copy; on an Ebda Chat page the
 * bar's CTA is the one action (a phone has it in the Menu). The Menu is the sheet of Ruling SITES-MENU-1, shared with help, docs and
 * status; which items sit in the bar and which in the Menu at each width is CSS (chrome.css, Ruling NAV-BAR-FIT-1): both are rendered.
 */
export function Header({
  locale,
  page = '',
  offHome = false,
}: {
  locale: Locale;
  page?: Page;
  offHome?: boolean;
}) {
  const c = COPY[locale];
  const lang = locale;
  const other: Locale = locale === 'ar' ? 'en' : 'ar';
  const kind = productOfPage(page);
  const home = studioHomeLink(lang);
  const t = siteNavLabels(lang);
  const products = siteNavProducts(lang);
  const resources = siteNavResources(lang);
  const studio = siteNavStudio(lang);
  const navBar = siteNavBar(lang);
  const login = siteNavLogin(lang, kind);
  const cta = siteNavCta(lang);
  const bar = kind === 'studio' ? null : productBar(kind, lang);
  const here = pagePath(locale, page).replace(/\/?$/, '/');
  // the address the site itself serves: a link without the slash costs a redirect (308, and 307 for /en) on every click
  const switchHref = pagePath(other, page).replace(/\/?$/, '/');
  const cur = (l: NavLink) => !!l.path && l.path === here;
  const productId = kind === 'store' ? 'store' : kind === 'chat' ? 'whatsapp' : null;
  const search = NOT_FOUND[locale];
  const primary: NavLink = cta;
  const headerCta = !bar || kind === 'store';
  return (
    <header className="site-header">
      <div className="wrap header-row">
        <PageLink href={home.path!} className="wordmark" aria-label={home.label}>
          <img src="/icon.svg" alt="" width={28} height={28} />
          <span className="wm-name">{home.label}</span>
        </PageLink>
        <nav aria-label={t.nav} className="nav">
          <ul className="nav-links">
            {navBar.map(l => (
              <li key={l.id}>
                <NavA locale={locale} l={l} current={cur(l)} section={l.id === productId} />
              </li>
            ))}
          </ul>
          <details className="nav-menu">
            {/* the static nav script sets aria-expanded on this summary before React hydrates it */}
            <summary suppressHydrationWarning>
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
                <path
                  className="nm-bars"
                  d="M4 7h16M4 12h16M4 17h16"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  fill="none"
                />
                <path
                  className="nm-x"
                  d="M6 6l12 12M18 6L6 18"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  fill="none"
                />
              </svg>
              <span className="menu-label">{t.menu}</span>
            </summary>
            <ul>
              {/* a phone's bar has no room for search: the header's live search (class "search", same sources); still a
                  plain GET form to the help search without script */}
              <li className="menu-search">
                <form
                  className="search"
                  role="search"
                  action={`https://${BRAND.domains.help}${locale === 'ar' ? '' : '/en'}/search/`}
                  data-sources={sourcesAttr(locale)}
                >
                  <input
                    name="q"
                    type="search"
                    aria-label={search.searchLabel}
                    placeholder={search.searchPlaceholder}
                    autoComplete="off"
                    enterKeyHint="search"
                  />
                  <button type="submit">{search.searchButton}</button>
                </form>
              </li>
              <li className="menu-group">
                <p>{t.products}</p>
                <ul>
                  {products.map(p => (
                    <li key={p.id}>
                      <NavA locale={locale} l={p} current={cur(p)} />
                    </li>
                  ))}
                </ul>
              </li>
              <li className="menu-group">
                <p>{t.resources}</p>
                <ul>
                  {resources.map(r => (
                    <li key={r.id}>
                      <NavA locale={locale} l={r} />
                    </li>
                  ))}
                </ul>
              </li>
              <li className="menu-group">
                <p>{t.studio}</p>
                <ul>
                  {studio.map(s => (
                    <li key={s.id}>
                      <NavA locale={locale} l={s} current={cur(s)} />
                    </li>
                  ))}
                </ul>
              </li>
              <li className="menu-group menu-login">
                <p>{login.label}</p>
                <ul>
                  {login.items.map(i => (
                    <li key={i.id}>
                      <NavA locale={locale} l={i} />
                    </li>
                  ))}
                </ul>
              </li>
              <li className="menu-lang">
                <a href={switchHref} hrefLang={other} lang={other}>
                  {c.nav.switchTo}
                </a>
              </li>
              <li className={headerCta ? 'menu-actions' : 'menu-actions menu-own-cta'}>
                <NavA locale={locale} l={bar ? bar.cta : primary} className="nav-cta menu-start" />
                <WhatsApp
                  label={c.whatsapp.label}
                  ariaLabel={c.whatsapp.aria}
                  locale={locale}
                  href={questionUrl(locale, offHome ? '404' : page)}
                />
              </li>
            </ul>
          </details>
        </nav>
        <div className="header-actions">
          <HeaderSearch locale={locale} />
          {/* Plain anchor on purpose (LANG-SWITCH-1): a locale change swaps <html lang/dir>, fonts and metadata, so it is
              always a full document load and never depends on the client router (RSC fetch / prefetch cache). */}
          <a
            href={switchHref}
            hrefLang={other}
            lang={other}
            className="lang-toggle"
            aria-label={c.nav.switchLabel}
          >
            {c.nav.switchTo}
          </a>
          {login.items.length === 1 ? (
            <NavA
              locale={locale}
              l={{ ...login.items[0], label: login.label }}
              className="link-login"
            />
          ) : (
            <div className="nav-products login-menu">
              <details>
                <summary suppressHydrationWarning>{login.label}</summary>
                <ul>
                  {login.items.map(i => (
                    <li key={i.id}>
                      <NavA locale={locale} l={i} />
                    </li>
                  ))}
                </ul>
              </details>
            </div>
          )}
          {headerCta && (
            <NavA locale={locale} l={primary} className="btn btn-primary header-start" />
          )}
        </div>
      </div>
      {bar && (
        <div className="product-bar">
          <div className="wrap product-row">
            <PageLink
              href={bar.chip.path!}
              className="product-chip"
              aria-current={cur(bar.chip) ? 'page' : undefined}
            >
              {bar.chip.label}
            </PageLink>
            <ul className="product-links">
              {bar.links.map(l => (
                <li key={l.id}>
                  <NavA locale={locale} l={l} current={cur(l)} />
                </li>
              ))}
            </ul>
            {kind !== 'store' && (
              <NavA locale={locale} l={bar.cta} className="btn btn-primary btn-sm product-cta" />
            )}
          </div>
        </div>
      )}
      <NavBehavior />
    </header>
  );
}
