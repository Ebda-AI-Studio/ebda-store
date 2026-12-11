import { describe, expect, it } from 'vitest';
import { BRAND } from '../../packages/shared/src/brand';
import { FACTS } from '../../packages/shared/src/foundation/facts';

/** The vendored facts module repeats the store zone and the company host as data (CONTENT-ONE-SOURCE-1); the Store BRAND owns the settings, so they must agree. */
describe('foundation facts agree with the Store BRAND on the zone and host settings', () => {
  it('store zone, legacy suffix, company host and the Chat hosts', () => {
    expect(FACTS.store.zone).toBe(BRAND.hosts.storeZone);
    expect(FACTS.store.legacySuffix).toBe(BRAND.domains.storeSuffix);
    expect(FACTS.hosts.company.host).toBe(BRAND.hosts.company);
    expect(FACTS.hosts.chat.host).toBe(BRAND.hosts.chat);
    expect(FACTS.hosts.chatApi.host).toBe(BRAND.domains.whatsappApp);
    expect(FACTS.contact.support).toBe(BRAND.supportEmail);
    expect(FACTS.contact.whatsapp).toBe(BRAND.contact.whatsapp);
  });
});
