import { SETUP_HELP, setupHelpUrl } from '../lib/setup-help';
import type { Locale } from '../lib/site';
import { SiteLink } from './SiteLink';

/** One quiet line under a main button: setup and moving are free, and the WhatsApp link names the page it sits on. */
export function SetupHelp({ locale, place }: { locale: Locale; place: string }) {
  const c = SETUP_HELP[locale];
  return (
    <p className="setup-help">
      {c.text}{' '}
      <SiteLink
        href={setupHelpUrl(locale, place)}
        locale={locale}
        data-setup-help={place || 'home'}
      >
        {c.link}
      </SiteLink>
    </p>
  );
}
