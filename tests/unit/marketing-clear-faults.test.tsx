/**
 * Clear faults found on ebda.app on 2026-12-22: the price switch and its buttons, claims and counts that must come
 * from the registries, and the words SITES-WORDS-1222 settled.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { whatsappDisplay } from '../../packages/shared/src/brand';
import { builtLooks, builtLookTemplates, getLook } from '../../packages/shared/src/looks';
import { SupportPage } from '../../apps/marketing/src/components/SupportPage';
import { SUPPORT_PAGE } from '../../apps/marketing/src/lib/support-page';
import { BillingToggle } from '../../apps/marketing/src/components/BillingToggle';
import { ComparePage } from '../../apps/marketing/src/components/ComparePage';
import { FeaturesPage } from '../../apps/marketing/src/components/FeaturesPage';
import { Header } from '../../apps/marketing/src/components/Header';
import { Home } from '../../apps/marketing/src/components/Home';
import { COMPARE, compareRows } from '../../apps/marketing/src/lib/compare';
import { CONTACT_FORM_COPY, errorLine } from '../../apps/marketing/src/lib/contact-form-copy';
import { COPY } from '../../apps/marketing/src/lib/content';
import { comparisonRows, PLANS } from '../../apps/marketing/src/lib/plans';
import { COMPARE_SLUGS, DEMO_STORES, SIGNUP_URL } from '../../apps/marketing/src/lib/site';
import { VERTICALS, VERTICAL_SLUGS, verticalLooks } from '../../apps/marketing/src/lib/verticals';
import { WHATSAPP_PAGE } from '../../apps/marketing/src/lib/whatsapp-page';

const MK = path.resolve(__dirname, '../../apps/marketing');
const LOCALES = ['ar', 'en'] as const;
const read = (p: string) => readFileSync(path.join(MK, p), 'utf8');
const LOOKS = builtLooks().length;
const TEMPLATES = builtLookTemplates().length;

describe.each(LOCALES)('price cards follow the switch (%s)', l => {
  const html = renderToStaticMarkup(<Home locale={l} />);
  const tag = (attr: string) => html.match(new RegExp(`<a [^>]*${attr}[^>]*>`))?.[0] ?? '';

  it('each plan has one main button per billing period, with that period in its link', () => {
    for (const p of PLANS) {
      const month = tag(`data-plan-cta="${p.id}"`);
      const year = tag(`data-plan-cta="${p.id}-yearly"`);
      expect(month, p.id).toContain(`${SIGNUP_URL}?plan=${p.id}&amp;interval=month`);
      expect(year, p.id).toContain(`${SIGNUP_URL}?plan=${p.id}&amp;interval=year`);
      expect(year, p.id).toContain('class="btn ');
      for (const [period, link] of [
        ['month', month],
        ['year', year],
      ])
        expect(html, p.id).toContain(`<span class="plan-go" data-bill="${period}">${link}`);
    }
  });

  it('says beside each yearly price that yearly is not refunded, with the policy', () => {
    const line = l === 'ar' ? 'الاشتراك السنوي مش بيترد.' : 'Yearly plans are not refunded.';
    const notes = html.match(/<p class="muted small plan-norefund" data-bill="year">.*?<\/p>/g);
    expect(notes).toHaveLength(PLANS.length);
    for (const note of notes!) {
      expect(note).toContain(line);
      // the link component adds the trailing slash only in the built site
      expect(note).toMatch(new RegExp(`href="${l === 'ar' ? '' : '/en'}/refund/?"`));
    }
    // the comparison table has a yearly price row of its own
    expect(html).toContain('<p class="muted small table-norefund" data-bill="year">');
  });

  it('the small yearly link goes away while Yearly is on', () => {
    for (const p of PLANS)
      expect(tag(`data-plan-cta-annual="${p.id}"`)).toContain('data-bill="month"');
  });

  it('the switch keeps a space between the word and the saving badge', () => {
    expect(renderToStaticMarkup(<BillingToggle locale={l} saving={25} />)).toContain(
      `${l === 'ar' ? 'سنوي' : 'Yearly'} <span class="billing-save">`
    );
  });
});

it('the yearly button keeps its layout when the switch shows it', () => {
  expect(read('src/app/globals.css')).toMatch(
    /#pricing\[data-billing='year'\] \.plan-go\[data-bill='year'\] \{\s*display: grid;/
  );
});

it('the fixed bottom button hides while the price cards are on screen', () => {
  expect(read('src/components/StickyCta.tsx')).toContain("getElementById('pricing')");
});

describe.each(LOCALES)('comparison advice never sends a shop away for what we have (%s)', l => {
  it('wholesale is not a reason to choose them while it is live on our side', () => {
    const live = compareRows().strength.some(r => r.id === 'b2b');
    for (const slug of COMPARE_SLUGS)
      if (live) expect(COMPARE[slug][l].chooseThem.join(' '), slug).not.toMatch(/wholesale|جملة/i);
  });
});

describe.each(LOCALES)('template and look counts come from the registry (%s)', l => {
  const both =
    l === 'ar' ? `${TEMPLATES} قوالب و${LOOKS} شكل` : `${TEMPLATES} templates, ${LOOKS} looks`;
  const pages = {
    home: renderToStaticMarkup(<Home locale={l} />),
    features: renderToStaticMarkup(<FeaturesPage locale={l} />),
    shopify: renderToStaticMarkup(<ComparePage locale={l} slug="shopify" />),
  };

  it('says how many there are', () => {
    expect(pages.features).toContain(both);
  });

  it('never says each template has three, or counts fifteen', () => {
    for (const [name, html] of Object.entries(pages))
      expect(html, name).not.toMatch(
        /3 looks each|(three|3) ready looks each|each with 3|كل قالب بـ3|fifteen|الخمستاشر/i
      );
  });

  it('the discovery file agrees', () => {
    expect(read('public/llms.txt')).toContain(`${LOOKS} looks in all`);
  });

  it('look names are the registry names', () => {
    for (const [template, items] of Object.entries(COPY[l].looks.items))
      items.forEach((item, i) => {
        const look = DEMO_STORES[template as keyof typeof DEMO_STORES].looks[i];
        expect(item.name, `${template}.${look}`).toBe(getLook(`${template}.${look}`)!.name[l]);
      });
  });

  it('every vertical description names its looks as the page shows them', () => {
    for (const slug of VERTICAL_SLUGS)
      for (const look of verticalLooks(slug, l))
        expect(VERTICALS[slug][l].desc, `${slug} ${look.id}`).toContain(look.name);
  });
});

it('a contact error says which field it is about', () => {
  expect(errorLine(CONTACT_FORM_COPY.en, 'name', 'required')).toBe('Name: This field is required.');
  expect(errorLine(CONTACT_FORM_COPY.ar, 'phone', 'required')).toBe(
    'رقم الموبايل: الحقل ده مطلوب.'
  );
  expect(read('src/components/ContactForm.tsx')).toContain('errorLine(f, k, errors[k]!)');
});

it('Ebda Chat prices do not offer a plan above Business', () => {
  const copy = JSON.stringify(WHATSAPP_PAGE);
  expect(copy).not.toMatch(/and above|وأعلى/);
});

describe.each(LOCALES)('phone menu search (%s)', l => {
  it('is the same live search as the header, over the whole site', () => {
    const html = renderToStaticMarkup(<Header locale={l} />);
    const menu = html.match(/<li class="menu-search">.*?<\/form>/s)?.[0] ?? '';
    expect(menu).toMatch(/<form class="search"/);
    expect(menu).toContain('data-sources=');
  });
});

it.each(LOCALES)('every plan shows the same support (GROWTH-SUPPORT-SAME-1222, %s)', l => {
  const row = comparisonRows(l).find(r => r.label === (l === 'ar' ? 'الدعم' : 'Support'))!;
  expect(new Set(row.cells)).toEqual(new Set([l === 'ar' ? 'فورم وواتساب' : 'Form and WhatsApp']));
});

describe.each(LOCALES)('support promises a person within one working day (%s)', l => {
  const html = renderToStaticMarkup(<SupportPage locale={l} />);

  it('makes no round-the-clock promise and mentions no assistant', () => {
    expect(JSON.stringify(SUPPORT_PAGE[l])).not.toMatch(
      /24 (hours|ساعة)|7 days|7 أيام|assistant|مساعد/i
    );
    expect(SUPPORT_PAGE[l].hoursP).toContain(whatsappDisplay());
  });

  it('has a WhatsApp button with the number written left to right', () => {
    const button = html.match(
      /<a [^>]*href="https:\/\/wa\.me\/[^>]*class="btn btn-primary.*?<\/a>/s
    );
    expect(button?.[0]).toContain(`<bdi dir="ltr">${whatsappDisplay()}</bdi>`);
    // words and number sit in one child, or the flex button drops the space between them
    expect(button?.[0]).toMatch(/<span>[^<]+ <bdi/);
  });
});

describe('words (SITES-WORDS-1222)', () => {
  it('one spelling of studio and of contact us (legal texts excepted)', () => {
    for (const dir of ['src/lib', 'src/components'])
      for (const f of readdirSync(path.join(MK, dir)))
        if (!f.startsWith('legal-'))
          expect(read(`${dir}/${f}`), f).not.toMatch(/الستوديو|تواصل معنا/);
  });
});
