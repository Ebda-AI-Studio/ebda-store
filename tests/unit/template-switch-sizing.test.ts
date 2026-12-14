import { describe, it, expect } from 'vitest';
import {
  applyTemplateFamily,
  layoutToDefinition,
  resolveLayoutSettings,
  getTemplateBaseline,
  type PageDefinition,
} from '@ebda/shared';

/** G3 point 6b: a switch of template must not keep the OLD template's image shapes as a "choice". */
const qamarDoc = (sizing?: Record<string, string>): PageDefinition => {
  const d = layoutToDefinition(resolveLayoutSettings({}, 'qamar'));
  return sizing ? { ...d, siteSettings: { ...d.siteSettings, sizing } } : d;
};
const sizingOf = (d: PageDefinition) => d.siteSettings?.sizing as Record<string, string>;
const switchTo = (d: PageDefinition, from: 'qamar' | 'dahab', to: 'qamar' | 'dahab') =>
  applyTemplateFamily(d, to, null, {
    fromSkin: { skin: from },
    toSkin: { skin: to },
  } as never);

describe('sizing on a template switch', () => {
  it('values equal to the old baseline become the new baseline', () => {
    const base = getTemplateBaseline('qamar').sizing;
    expect(sizingOf(qamarDoc())).toMatchObject({
      heroAspect: base.heroAspect,
      productImageAspect: base.productImageAspect,
    });
    const out = switchTo(qamarDoc(), 'qamar', 'dahab');
    const dahab = getTemplateBaseline('dahab').sizing;
    expect(sizingOf(out)).toMatchObject({
      heroAspect: dahab.heroAspect,
      productImageAspect: dahab.productImageAspect,
      categoryImageAspect: dahab.categoryImageAspect,
    });
  });
  it('a real choice stays, the leftovers around it move', () => {
    const base = getTemplateBaseline('qamar').sizing;
    const out = switchTo(
      qamarDoc({ ...base, productImageAspect: '3:4' } as never),
      'qamar',
      'dahab'
    );
    expect(sizingOf(out).productImageAspect).toBe('3:4');
    expect(sizingOf(out).heroAspect).toBe(getTemplateBaseline('dahab').sizing.heroAspect);
  });
  it('no skin change, no change of the stored data', () => {
    const d = qamarDoc();
    expect(sizingOf(switchTo(d, 'qamar', 'qamar'))).toEqual(sizingOf(d));
    expect(applyTemplateFamily(d, 'qamar', null, {}).siteSettings.sizing).toEqual(sizingOf(d));
  });
});
