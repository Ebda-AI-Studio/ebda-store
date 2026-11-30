import { describe, it, expect } from 'vitest';
import {
  definitionToLayout,
  layoutToDefinition,
  reduceDocument,
  resolveLayoutSettings,
  type PageDefinition,
} from '@ebda/shared';
import { documentSectionRefs, unhideForFetch } from './builder-fetch-doc';

const base = (): PageDefinition => layoutToDefinition(resolveLayoutSettings({}));

const withSpotlight = (hidden: boolean): PageDefinition => {
  const d = base();
  d.sections.push({
    id: 'spot-1',
    type: 'product-spotlight',
    settings: { productSource: 'manual', manualProductIds: ['p-1'], limit: 4 },
    hidden,
  });
  return d;
};

describe('builder canvas data fetch vs hide/unhide', () => {
  it('reducer: hide then unhide a section clears the flag', () => {
    const d = withSpotlight(false);
    const hid = reduceDocument(d, { type: 'setSectionHidden', id: 'spot-1', hidden: true }).doc;
    const shown = reduceDocument(hid, {
      type: 'setSectionHidden',
      id: 'spot-1',
      hidden: false,
    }).doc;
    expect(shown.sections.find(n => n.id === 'spot-1')?.hidden).toBe(false);
  });

  it('a section hidden at load still has its product refs fetched (fails without unhideForFetch)', () => {
    const d = withSpotlight(true);
    expect(documentSectionRefs(d).productIds).toEqual([]); // the render-side skip is unchanged
    expect(documentSectionRefs(unhideForFetch(d)).productIds).toEqual(['p-1']);
  });

  it('a hidden shop-the-look block still has its pieces fetched', () => {
    const d = base();
    d.sections.push({
      id: 'look-1',
      type: 'shop-the-look',
      settings: {},
      blocks: [{ id: 'b1', type: 'look', settings: { productIds: ['p-9'] }, hidden: true }],
    });
    expect(documentSectionRefs(d).productIds).toEqual([]);
    expect(documentSectionRefs(unhideForFetch(d)).productIds).toEqual(['p-9']);
  });

  it('a hidden layout-backed section (testimonials) projects as enabled for the fetch', () => {
    const d = base();
    const t = d.sections.find(n => n.type === 'testimonials')!;
    t.hidden = true;
    expect(definitionToLayout(d).testimonials.enabled).toBe(false);
    expect(definitionToLayout(unhideForFetch(d)).testimonials.enabled).toBe(true);
  });

  it('does not mutate the input document', () => {
    const d = withSpotlight(true);
    const snap = JSON.stringify(d);
    unhideForFetch(d);
    expect(JSON.stringify(d)).toBe(snap);
  });
});
