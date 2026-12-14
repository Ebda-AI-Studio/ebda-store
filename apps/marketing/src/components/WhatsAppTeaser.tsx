import { pagePath, type Locale } from '../lib/site';
import { WHATSAPP_PAGE } from '../lib/whatsapp-page';
import { PageLink } from './PageLink';

/** A short block that points to the Ebda Chat page (/features, above the comparisons). */
export function WhatsAppTeaser({ locale }: { locale: Locale }) {
  const t = WHATSAPP_PAGE[locale].teaser;
  return (
    <div className="wa-teaser">
      <h3>{t.h}</h3>
      <p>{t.p}</p>
      <p className="actions">
        <PageLink href={pagePath(locale, 'whatsapp')} className="btn btn-ghost">
          {t.cta}
        </PageLink>
      </p>
    </div>
  );
}
