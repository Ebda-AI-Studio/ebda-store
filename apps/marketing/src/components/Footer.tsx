import { PageLink } from './PageLink';
import { SITE_SOCIAL_ICONS, siteFooter, type NavLink } from '@ebda/shared/brand';
import { SiteLink } from './SiteLink';
import { CookieSettingsButton } from './CookieSettingsButton';
import { COPYRIGHT_YEAR } from '../lib/copyright-year';
import { footerExploreColumns } from '../lib/footer-explore';
import { questionUrl } from '../lib/setup-help';
import { absoluteUrl, pagePath, type Locale, type PageSlug } from '../lib/site';

/**
 * The ONE footer, identical on every marketing page and on help, docs and status: the brand column and six link
 * columns (Products, Compare, A store for, Resources, Studio, Legal), drawn from the brand module's `siteFooter` (which the support sites
 * render through `siteFooterHtml`; tests/unit/studio-nav-footer.test.ts keeps them equal). `page` only names the
 * page in the ready WhatsApp message: the footer does not vary by product.
 */
/** A social icon (shared paths from the brand module, so docs/help/status draw the same one). */
function SocialIcon({ id }: { id: string }) {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false">
      {(SITE_SOCIAL_ICONS[id] ?? []).map(p =>
        p.fill ? (
          <path key={p.d} d={p.d} fill="currentColor" />
        ) : (
          <path
            key={p.d}
            d={p.d}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )
      )}
    </svg>
  );
}

/** The contact list; on the 404 the WhatsApp number carries the "from the site" message. */
function brandContacts(
  contacts: ReturnType<typeof siteFooter>['brand']['contacts'],
  locale: Locale,
  offHome: boolean
) {
  return offHome
    ? contacts.map(c => (c.id === 'whatsapp' ? { ...c, href: questionUrl(locale, '404') } : c))
    : contacts;
}

/** `offHome` is the 404: it has no page of its own, so its WhatsApp message says "from the site", not "from the home page". */
export function Footer({
  locale,
  page = '',
  offHome = false,
}: {
  locale: Locale;
  page?: PageSlug;
  offHome?: boolean;
}) {
  const f = siteFooter(locale, absoluteUrl(pagePath(locale, page)));
  const contacts = brandContacts(f.brand.contacts, locale, offHome);
  const A = ({ l }: { l: NavLink }) =>
    l.path ? (
      <PageLink href={l.path}>{l.label}</PageLink>
    ) : (
      <SiteLink href={l.href} locale={locale}>
        {l.label}
      </SiteLink>
    );
  return (
    <footer className="site-footer band-dark sf">
      <div className="wrap">
        <div className="sf-grid sf-grid-wide">
          <div className="sf-brand">
            <p className="sf-name">
              <img src="/icon.svg" alt="" className="sf-mark" width={24} height={24} />
              <span>{f.brand.name}</span>
            </p>
            <p className="sf-mission">{f.brand.mission}</p>
            <dl className="sf-contact">
              {contacts.map(c => (
                <div key={c.id}>
                  <dt>{c.label}</dt>
                  <dd>
                    <SiteLink
                      href={c.href}
                      locale={locale}
                      dir={c.id === 'whatsapp' ? 'ltr' : undefined}
                    >
                      {c.value}
                    </SiteLink>
                  </dd>
                </div>
              ))}
            </dl>
            <ul className="sf-social">
              {f.brand.social.map(a => (
                <li key={a.id}>
                  <SiteLink href={a.href} locale={locale} aria-label={a.ariaLabel}>
                    <SocialIcon id={a.id} />
                    <span>{a.label}</span>
                  </SiteLink>
                </li>
              ))}
            </ul>
          </div>
          {[...f.columns.slice(0, 1), ...footerExploreColumns(locale), ...f.columns.slice(1)].map(
            col => (
              <nav
                key={col.id}
                className={`sf-col sf-col-${col.id}`}
                aria-labelledby={`sf-${col.id}`}
              >
                <h2 id={`sf-${col.id}`}>{col.title}</h2>
                <ul>
                  {col.links.map(l => (
                    <li
                      key={l.id}
                      className={
                        'desktopOnly' in l && l.desktopOnly
                          ? 'sf-d'
                          : 'phoneOnly' in l && l.phoneOnly
                            ? 'sf-m'
                            : undefined
                      }
                    >
                      {'action' in l && l.action === 'cookies' ? (
                        <CookieSettingsButton label={l.label} />
                      ) : (
                        <A l={l} />
                      )}
                    </li>
                  ))}
                </ul>
              </nav>
            )
          )}
        </div>
        <div className="sf-bottom">
          <p className="muted small">{f.copyright(COPYRIGHT_YEAR)}</p>
        </div>
      </div>
    </footer>
  );
}
