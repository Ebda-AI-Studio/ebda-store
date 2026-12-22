// @vitest-environment jsdom
/**
 * ebdaaistudio.com, the way to an enquiry: every `?topic=` link lands on a choice the form really has, buying links are
 * not filed as support, each service has its own contact button, the language switch keeps the topic, the phone menu
 * closes, and the founding year shows without the day (SITES-WORDS-1222).
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { allPages } from '../../apps/company/src/render';
import { FOUNDER_LED } from '../../apps/company/src/services-page';
import { pagePath } from '../../apps/company/src/site';
import { BRAND } from '../../packages/shared/src/brand';

const pages = allPages();
const doc = (path: string) =>
  new DOMParser().parseFromString(pages.find(p => p.path === path)!.html, 'text/html');
const run = (file: string) => new Function(readFileSync(`apps/company/src/${file}`, 'utf8'))();

afterEach(() => {
  document.body.innerHTML = '';
  window.history.replaceState(null, '', '/');
});

describe.each(['ar', 'en'] as const)('company site enquiry paths (%s)', l => {
  const options = [...doc(pagePath(l, 'contact')).querySelectorAll('select[name="topic"] option')]
    .map(o => o.getAttribute('value'))
    .filter(Boolean);
  const topicLinks = pages
    .filter(p => p.path.startsWith('/en/') === (l === 'en'))
    .flatMap(p => [...p.html.matchAll(/href="([^"]*\?topic=([^"#&]+)[^"]*)"/g)])
    .map(m => m[2]!);

  it('every topic link matches an option, and none files a buyer as support', () => {
    expect(topicLinks.length).toBeGreaterThan(3);
    for (const t of topicLinks) expect(options).toContain(t);
    expect(topicLinks.filter(t => t.endsWith('-support'))).toEqual([]);
    expect(options).toEqual(expect.arrayContaining(['open-store', 'want-chat']));
  });

  it('each service has a contact button with its own topic', () => {
    const d = doc(pagePath(l, 'services'));
    for (const id of [...BRAND.services.map(s => s.id), 'marketing']) {
      const href = `${pagePath(l, 'contact')}?topic=${id}#form`;
      expect(d.querySelector(`a.row-ask[href="${href}"]`), id).not.toBeNull();
    }
  });

  it('Services and About say the same sentence about who does the work', () => {
    for (const page of ['services', 'about'] as const)
      expect(doc(pagePath(l, page)).body.textContent, page).toContain(FOUNDER_LED[l]);
  });

  it('shows the founding year and never the day', () => {
    // BRAND holds the year only (COMPANY-INFO-1222): the guard is that no page data carries a full date
    for (const p of pages) {
      expect(p.html, p.path).not.toMatch(/"foundingDate":"\d{4}-/);
      expect(p.html, p.path).not.toContain('2026-09-11'); // the day the pages printed before
    }
    expect(doc(pagePath(l, 'about')).querySelector('dl')!.textContent).toContain(
      BRAND.company.foundedOn
    );
  });

  it('keeps the chosen topic when the language changes', () => {
    const other = pagePath(l === 'ar' ? 'en' : 'ar', 'contact');
    window.history.replaceState(null, '', `${pagePath(l, 'contact')}?topic=marketing`);
    document.body.innerHTML = doc(pagePath(l, 'contact')).body.innerHTML;
    run('contact.js');
    const links = () => [...document.querySelectorAll('a.lang')].map(a => a.getAttribute('href'));
    expect(links()).toEqual([`${other}?topic=marketing#form`, `${other}?topic=marketing#form`]);
    const select = document.querySelector<HTMLSelectElement>('select[name="topic"]')!;
    select.value = 'want-chat';
    select.dispatchEvent(new Event('change'));
    expect(links()[0]).toBe(`${other}?topic=want-chat#form`);
  });

  it('the phone menu closes on Escape and on a tap outside, not on a tap inside', () => {
    document.body.innerHTML = doc(pagePath(l, 'home')).body.innerHTML;
    run('menu.js');
    const menu = document.querySelector<HTMLDetailsElement>('details.menu')!;
    const tap = (el: Element) => el.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    menu.open = true;
    tap(menu.querySelector('nav')!);
    expect(menu.open).toBe(true);
    tap(document.querySelector('main')!);
    expect(menu.open).toBe(false);
    menu.open = true;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(menu.open).toBe(false);
    expect(document.activeElement).toBe(menu.querySelector('summary'));
  });
});
