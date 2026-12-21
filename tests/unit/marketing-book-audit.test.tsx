/**
 * Book audit of the public sites, 2026-12-08 (Ruling AUDITS-BUILD-ALL-1): the promises the pages make about the trial, setup help and
 * Ebda Chat stay true, and claims without proof stay out.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { chatStart, WHATSAPP_PACKAGES } from '../../packages/shared/src/brand';
import { CompareHub } from '../../apps/marketing/src/components/CompareHub';
import { ComparePage } from '../../apps/marketing/src/components/ComparePage';
import { FeaturesPage } from '../../apps/marketing/src/components/FeaturesPage';
import { Home } from '../../apps/marketing/src/components/Home';
import { VerticalPage } from '../../apps/marketing/src/components/VerticalPage';
import { WhatsAppPage } from '../../apps/marketing/src/components/WhatsAppPage';
import { FEATURES_PAGE } from '../../apps/marketing/src/lib/capabilities';
import { DAY_15 } from '../../apps/marketing/src/lib/setup-help';
import { COMPARE_SLUGS, FOR_SLUGS } from '../../apps/marketing/src/lib/site';
import { allPages, notFound } from '../../apps/company/src/render';

const ROOT = path.resolve(__dirname, '../..');
const LOCALES = ['ar', 'en'] as const;
const messages = (html: string) =>
  [...html.matchAll(/href="https:\/\/wa\.me\/\d+\?text=([^"]+)"/g)].map(m =>
    decodeURIComponent(m[1])
  );

describe('day 15 follows the billing code', () => {
  it('the trial and pause lengths are the ones billing uses', () => {
    const period = readFileSync(path.join(ROOT, 'apps/api/src/services/billing/period.ts'), 'utf8');
    const num = (name: RegExp) => Number(period.match(name)?.[1]);
    const trial = num(/export const TRIAL_DAYS = (\d+)/);
    const pause = num(/export const INSTAPAY_GRACE_DAYS = (\d+)/);
    expect(trial).toBeGreaterThan(0);
    expect(pause).toBeGreaterThan(0);
    const [ar, en] = LOCALES.map(l => DAY_15[l].lines.join(' '));
    expect(ar).toContain(`أول ${trial} يوم`);
    expect(ar).toContain(`خلال ${pause} أيام`);
    expect(en).toContain(`first ${trial} days`);
    expect(en).toContain(`within ${pause} days`);
  });
});

describe.each(LOCALES)('free setup help (%s)', l => {
  it('the line stands on every selling page, and its message names that page', () => {
    const pages = [
      <Home key="h" locale={l} />,
      <FeaturesPage key="f" locale={l} />,
      <CompareHub key="c" locale={l} />,
      ...COMPARE_SLUGS.map(s => <ComparePage key={s} locale={l} slug={s} />),
      ...FOR_SLUGS.map(s => <VerticalPage key={s} locale={l} slug={s} />),
    ];
    const names = pages.map(p => {
      const line = renderToStaticMarkup(p).match(/<p class="setup-help">.*?<\/p>/s)?.[0] ?? '';
      return messages(line)[0]?.match(/\((?:من|from) (.+)\)$/)?.[1];
    });
    expect(names).not.toContain(undefined);
    expect(names).not.toContain(l === 'ar' ? 'الموقع' : 'the site');
    expect(new Set(names).size).toBe(pages.length);
  });
});

describe.each(LOCALES)('Ebda Chat buttons (%s)', l => {
  const html = renderToStaticMarkup(<WhatsAppPage locale={l} />);
  it('every paid package, monthly and yearly, has its own message', () => {
    for (const p of WHATSAPP_PACKAGES.filter(x => x.priceMinor > 0)) {
      const link = html.match(new RegExp(`<a [^>]*data-plan-cta="${p.id}"[^>]*>`))?.[0] ?? '';
      const [message] = messages(link);
      expect(message, p.id).toBeTruthy();
      expect(/سنوي|yearly/.test(message), p.id).toBe(p.periodMonths === 12);
    }
  });
  it('the one setting switches the buttons back to the Chat app', () => {
    expect(chatStart(l, undefined, true).href).toBe('https://chat.ebda.app');
    expect(chatStart(l, undefined, false).href).toMatch(/^https:\/\/wa\.me\//);
  });
});

describe('claims without proof stay out', () => {
  const pages = LOCALES.flatMap(l => [
    renderToStaticMarkup(<Home locale={l} />),
    renderToStaticMarkup(<FeaturesPage locale={l} />),
    ...FOR_SLUGS.map(s => renderToStaticMarkup(<VerticalPage locale={l} slug={s} />)),
  ]);
  const company = allPages().map(p => p.html);
  it('no "in minutes", no SMS reminders, no free plan, no builders words', () => {
    // what a visitor reads: the text without the tags (a card's id may be "b2b")
    for (const h of [...pages, ...company].map(x => x.replace(/<[^>]+>/g, ' '))) {
      expect(h).not.toMatch(/في دقايق|in minutes/i);
      expect(h).not.toMatch(/\bSMS\b|llms\.txt|\bB2B\b|من جهة السيرفر|server-side/i);
      expect(h).not.toMatch(/باقة مجانية|الباقة المجانية|free plan/i);
      expect(h).not.toContain('بيع ورد على');
    }
  });
  it('no page promises an AI assistant for shoppers or offers on WhatsApp', () => {
    for (const h of [...pages, ...company]) {
      expect(h).not.toMatch(/مساعد ذكي|بيرد على عملائك من|AI assistant, if|hands over when/);
      expect(h).not.toMatch(/عروض للي وافق|عرضك يوصل للعملاء|Offers only to|Your offer goes to/);
    }
  });
  it('COPY-3413: the sub under the headline names the buyer first, and no Google link repeats under the numbers', () => {
    const ar = renderToStaticMarkup(<Home locale="ar" />);
    const en = renderToStaticMarkup(<Home locale="en" />);
    expect(ar).toMatch(/<p class="hero-sub">بدل ما ترد على «بكام؟» طول اليوم/);
    expect(en).toMatch(/<p class="hero-sub">Instead of answering “how much\?” all day/);
    for (const html of [ar, en]) {
      const hero = html.match(/<section class="hero .*?<\/section>/s)![0];
      const afterFacts = hero.slice(hero.indexOf('<dl class="facts"'));
      expect(afterFacts).not.toMatch(/<a [^>]*href="[^"]*google/i);
    }
  });
  it('no page promises a place in Google or a link to an ad account', () => {
    const descriptions = LOCALES.map(l => FEATURES_PAGE[l].desc);
    const llms = readFileSync(path.join(ROOT, 'apps/marketing/public/llms-full.txt'), 'utf8');
    for (const h of [...pages, ...company, ...descriptions, llms]) {
      // «الظهور في جوجل» stays: it is the name of a part of the product screen, shown in the AI example
      expect(/متجرك يظهر في جوجل|(?<!ال)ظهور في جوجل/.test(h)).toBe(false);
      expect(h).not.toMatch(/حسابات إعلاناتك|ad accounts/);
    }
  });
  it.each(LOCALES)('every demo link opens the shop in the language of the page (%s)', l => {
    const own = [
      <Home key="h" locale={l} />,
      ...FOR_SLUGS.map(s => <VerticalPage key={s} locale={l} slug={s} />),
    ].map(p => renderToStaticMarkup(p));
    for (const h of own) {
      const demos = [...h.matchAll(/href="(https:\/\/storedemo[^"]*)"/g)].map(m => new URL(m[1]));
      expect(demos.length).toBeGreaterThan(0);
      for (const d of demos) expect(d.pathname).toBe(`/${l}`);
    }
  });
  it('the order journey is announced from where it starts: the product page', () => {
    for (const s of FOR_SLUGS) {
      expect(renderToStaticMarkup(<VerticalPage locale="ar" slug={s} />)).toContain(
        'رحلة طلب واحد من صفحة المنتج للشحن'
      );
      expect(renderToStaticMarkup(<VerticalPage locale="en" slug={s} />)).toContain(
        'One order, from the product page to the shipment'
      );
    }
  });
  it('the company site loads its typeface from its own address, the page script first', () => {
    for (const p of allPages()) {
      expect(p.html).not.toMatch(/fonts\.(googleapis|gstatic)\.com/);
      expect(p.html.match(/rel="preload" href="\/fonts\/look\/[^"]+\.woff2"/g)).toHaveLength(2);
    }
  });
  it('the company home does not promise the two-button order confirmation', () => {
    for (const h of company) {
      expect(h).not.toMatch(/زرّين|two buttons/);
      // the Chat picture shows the conversation and the order, no decision buttons and no AI reply
      expect(h).not.toMatch(/>(تأكيد الطلب|رفض|رد المساعد الذكي|Confirm order|Refuse|AI reply)</);
    }
  });
  it.each(LOCALES)('every group of sample order notices has its label (%s)', l => {
    const home = renderToStaticMarkup(<Home locale={l} />);
    const features = renderToStaticMarkup(<FeaturesPage locale={l} />);
    const story = features.match(/<section id="story".*?<\/section>/s)?.[0] ?? '';
    const hero = home.match(/<section class="hero .*?<\/section>/s)?.[0] ?? '';
    for (const part of [hero, story])
      expect(part).toMatch(/data-sample-label="">(مثال توضيحي|Example only)/);
  });
});

describe('the founder and the company site', () => {
  it('both about pages name the founder; the company 404 names the studio', () => {
    const about = allPages().filter(p => p.path.endsWith('/about/'));
    expect(about).toHaveLength(2);
    expect(about[0].html).toContain('أحمد شرف');
    expect(about[1].html).toContain('Ahmad Sharaf');
    // the story and how we work moved to the company about page (DOMAIN-SPLIT-CLEAN-1)
    expect(about[0].html).toContain('عندي فكرة');
    expect(about[1].html).toContain('I have an idea');
    expect(about[0].html).toContain('إزاي بنشتغل');
    expect(about[1].html).toContain('How we work');
    expect(notFound('ar')).toMatch(/<title>[^<]*ابدأ ستوديو للذكاء الاصطناعي<\/title>/);
    expect(notFound('en')).toMatch(/<title>[^<]*Ebda AI Studio<\/title>/);
  });
});
