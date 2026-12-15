import { describe, expect, it } from 'vitest';
import en from '../../../../../../i18n/messages/en.json';
import ar from '../../../../../../i18n/messages/ar.json';

/** A sentence that tells the merchant to press something must use the button's real name, in both languages. */
describe.each([
  ['en', en],
  ['ar', ar],
])('Shopify import copy (%s) names the real buttons', (_name, messages) => {
  const s = (messages as typeof en).bulk.shopifyImport;
  const tabs = (messages as typeof en).bulk.tabs;
  const page = (messages as typeof en).bulk.page;

  it('the intro names "Look at this shop" and "Start import"', () => {
    expect(s.intro).toContain(s.check);
    expect(s.intro).toContain(s.start);
  });

  it('the hints name the buttons they unlock', () => {
    expect(s.checkNeedsAddress).toContain(s.check);
    expect(s.startNeedsOwnership).toContain(s.start);
  });

  it('the lost-connection text names its button', () => {
    expect(s.interrupted).toContain(s.retry);
  });

  it('the "find it again" text names the page and the tab', () => {
    expect(s.progress.safeToClose).toContain(page.title);
    expect(s.progress.safeToClose).toContain(tabs.shopify);
  });
});
