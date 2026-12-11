// Ebda AI Studio's founder in the ebda.app entity graph (Ahmad, 2026-11-11): the studio Organization on the studio home
// names Ahmad Sharaf under the same Person @id mypovonai.com and whisky11.com publish, so the three graphs join; and
// llms.txt names him.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import * as seo from '../../apps/marketing/src/lib/seo';
import { FOUNDER, ORGANIZATION_ID, SOCIAL_SAME_AS } from '../../packages/shared/src/brand';
import { FACTS } from '../../packages/shared/src/foundation/facts';

const PERSON = 'https://mypovonai.com/#person';
const ORG = 'https://ebdaaistudio.com/#organization';
type Node = { '@id'?: string; founder?: { '@id': string; sameAs: readonly string[] } };
const studioOrgs = (graph: { '@graph': Node[] }) => graph['@graph'].filter(n => n['@id'] === ORG);

describe('Ebda AI Studio founder entity', () => {
  it('the studio Organization carries founder = the shared Person @id, with mypovonai.com sameAs', () => {
    expect(ORGANIZATION_ID).toBe(ORG);
    expect(FACTS.company.organizationId).toBe(ORG);
    expect(FOUNDER['@id']).toBe(PERSON);
    expect(FOUNDER.sameAs).toEqual(['https://mypovonai.com']);
    for (const locale of ['ar', 'en'] as const) {
      const graphs = [seo.studioJsonLd(locale)];
      for (const g of graphs) {
        const orgs = studioOrgs(g as unknown as { '@graph': Node[] });
        expect(orgs.length).toBeGreaterThan(0);
        for (const o of orgs) expect(o.founder?.['@id']).toBe(PERSON);
      }
    }
  });

  it('llms.txt names the founder', () => {
    const llms = readFileSync('apps/marketing/public/llms.txt', 'utf8');
    expect(llms).toContain('Founder: Ahmad Sharaf (https://mypovonai.com).');
  });
});

describe('Ebda AI Studio public profiles', () => {
  const profiles = SOCIAL_SAME_AS;
  it('the studio Organization carries the foundation profiles as sameAs, from EBDA.social', () => {
    for (const locale of ['ar', 'en'] as const) {
      const orgs = studioOrgs(
        seo.studioJsonLd(locale) as unknown as { '@graph': Node[] }
      ) as unknown as { sameAs: string[] }[];
      expect(orgs.length).toBeGreaterThan(0);
      for (const o of orgs) expect(o.sameAs).toEqual(profiles);
    }
  });
  it('llms.txt lists the profiles', () => {
    const llms = readFileSync('apps/marketing/public/llms.txt', 'utf8');
    for (const p of profiles) expect(llms).toContain(p);
  });
});
