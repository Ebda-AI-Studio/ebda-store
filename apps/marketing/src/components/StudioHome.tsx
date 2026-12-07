import { PageLink } from './PageLink';
import '@/app/studio-clarity.css';
import { hostUrl } from '@ebda/shared/facts';
import { COPY } from '../lib/content';
import { STUDIO_HOME, homePlanRows } from '../lib/studio-home';
import { SIGNUP_URL, STORE_HOME, pagePath, type Locale } from '../lib/site';
import { studioJsonLd } from '../lib/seo';
import { comingSoonItems, comingSoonLabels } from '../lib/coming-soon';
import { Footer } from './Footer';
import { Header } from './Header';
import { AiAtWork } from './AiAtWork';
import { Journey } from './Journey';
import { studioJourney } from '../lib/studio-journey';
import { JsonLd } from './JsonLd';
import { PayVisual, ReceiptVisual } from './ReceiptVisual';
import { SiteLink } from './SiteLink';
import { StoreVisual } from './StoreVisual';
import { WhatsApp } from './WhatsApp';

/**
 * The Ebda AI Studio home (`/`, `/en`), Rulings MKT-HOME-1 and BRAND-TECH-1, made Store-first on 2026-12-07 (Ahmad: the Store is finished
 * first, then Chat): one message and one action in the hero, one example order with the real product parts, the price, free help to start,
 * the AI band, then Ebda Chat as the second product and one quiet line for Ebda CRM and Ebda ERP. Company services are one plain link to
 * the company site (DOMAINS-1130). All text is DOM. The Store landing itself lives at /store (Ruling MKT-STORE-FROZEN-1);
 * `hash-forward.js` forwards old `/#pricing` links, so no section here uses one of its ids.
 */
export function StudioHomePage({ locale }: { locale: Locale }) {
  const c = STUDIO_HOME[locale];
  const rtl = locale === 'ar';
  const w = COPY[locale].whatsapp;
  const soon = comingSoonItems(locale);
  const soonLabels = comingSoonLabels(locale);
  const company = hostUrl('company') + (rtl ? '/' : '/en/');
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
                <a href="#how" className="sh-textlink">
                  {c.heroHow}
                </a>
              </p>
              <p className="sh-help-line">
                <a href="#help" className="sh-textlink">
                  {c.heroHelp}
                </a>
              </p>
              <dl className="sh-facts-strip">
                {c.facts.map(f => (
                  <div key={f.k}>
                    <dt>{f.k}</dt>
                    <dd>{f.v}</dd>
                  </div>
                ))}
              </dl>
            </header>
            <StoreVisual locale={locale} />
          </div>
        </section>

        <section className="sh-sec" aria-labelledby="sh-how-h" id="how">
          <div className="wrap sh-how">
            <h2 className="sh-h2" id="sh-how-h">
              {c.how.h}
            </h2>
            <p className="sh-how-lead">{c.how.lead}</p>
            <div className="sh-journey">
              <Journey {...studioJourney(locale)} plain />
            </div>
            <p className="muted small sh-example">{c.how.example}</p>
            <div className="sh-proof">
              <PayVisual locale={locale} />
              <ReceiptVisual locale={locale} />
            </div>
            <p className="actions">
              <SiteLink href={SIGNUP_URL} locale={locale} className="btn btn-primary btn-lg">
                {c.store.cta}
              </SiteLink>
            </p>
          </div>
        </section>

        <section className="sh-sec" aria-labelledby="sh-plans-h" id="plans">
          <div className="wrap sh-grid">
            <div>
              <h2 className="sh-h2" id="sh-plans-h">
                {c.plans.h}
              </h2>
              <p className="sh-plans-lead">{c.plans.lead}</p>
            </div>
            <div className="sh-body">
              <ul className="sh-plan-rows">
                {homePlanRows(locale).map(p => (
                  <li key={p.id} data-plan={p.id}>
                    <span className="sh-plan-name">{p.name}</span>
                    <span className="sh-plan-tag">{p.tag}</span>
                    <span className="sh-plan-price">
                      {p.price} <span className="muted">{c.plans.perMonth}</span>
                    </span>
                  </li>
                ))}
              </ul>
              <p className="muted small">{COPY[locale].pricing.note}</p>
              <p className="actions">
                <PageLink href={`${STORE_HOME[locale]}/#pricing`} className="btn btn-ghost">
                  {c.plans.more}
                </PageLink>
              </p>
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

        <section className="sh-sec" aria-labelledby="sh-help-h" id="help">
          <div className="wrap sh-grid">
            <h2 className="sh-h2" id="sh-help-h">
              {c.help.h}
            </h2>
            <div className="sh-body">
              <p className="sh-help-p">{c.help.p}</p>
              <ul className="sh-facts">
                {c.help.points.map(t => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
              <p className="actions">
                <WhatsApp label={c.help.whatsapp} ariaLabel={w.aria} locale={locale} />
                <PageLink
                  href={`${pagePath(locale, 'contact')}/?topic=store-support#form`}
                  className="btn btn-ghost"
                >
                  {c.help.form}
                </PageLink>
              </p>
            </div>
          </div>
        </section>

        <section className="sh-sec" aria-labelledby="sh-chat-h" id="chat">
          <div className="wrap sh-grid">
            <h2 className="sh-h2" id="sh-chat-h">
              {c.chat.h}
            </h2>
            <div className="sh-body">
              <p className="sh-help-p">{c.chat.p}</p>
              <ul className="sh-facts">
                {c.chat.points.map(t => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
              <p className="actions">
                <PageLink href={pagePath(locale, 'whatsapp')} className="btn btn-ghost">
                  {c.chat.more}
                </PageLink>
              </p>
            </div>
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
                <SiteLink href={SIGNUP_URL} locale={locale} className="btn btn-primary btn-lg">
                  {c.store.cta}
                </SiteLink>
                <PageLink href={pagePath(locale, 'contact')} className="btn btn-ghost btn-lg">
                  {c.trust.contactCta}
                </PageLink>
                <PageLink href={pagePath(locale, 'terms')} className="sh-textlink">
                  {c.trust.legalLabel}
                </PageLink>
              </p>
              {soon.length > 0 && (
                <p className="muted small sh-quiet" data-coming-soon="row">
                  {soon.map((it, i) => (
                    <strong key={it.id} className="sh-soon-name" data-coming-soon={it.id}>
                      {i > 0 ? ' · ' : ''}
                      {it.name}
                    </strong>
                  ))}{' '}
                  <span className="sh-badge">{soonLabels.label}</span>{' '}
                  <PageLink
                    href={`${pagePath(locale, 'contact')}/?topic=products#form`}
                    className="sh-textlink"
                  >
                    {soonLabels.notify}
                  </PageLink>
                </p>
              )}
              <p className="muted small sh-quiet">
                {c.company.p}{' '}
                <SiteLink href={company} locale={locale}>
                  {c.company.link}
                </SiteLink>
              </p>
            </div>
          </div>
        </section>
      </main>
      <Footer locale={locale} page="" />
      <script src="/hash-forward.js" defer />
    </>
  );
}
