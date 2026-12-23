/**
 * Register 385: a store that never saved header or footer settings had no Header node in the editor, so its menu and
 * logo could not be edited (no template defines `header` by default).
 */
import { describe, expect, it } from 'vitest';
import {
  definitionToLayout,
  layoutToDefinition,
  publishedDocumentAgrees,
  resolveLayoutSettings,
  withChromeSections,
} from '@ebda/shared';

const bare = layoutToDefinition(resolveLayoutSettings({}, 'qamar'));

describe('withChromeSections', () => {
  it('adds the header and footer a store never saved', () => {
    expect(bare.sectionGroups.header.some(n => n.type === 'header')).toBe(false);
    const out = withChromeSections(bare);
    expect(out.sectionGroups.header.map(n => n.type)).toContain('header');
    expect(out.sectionGroups.footer.map(n => n.type)).toEqual(['footer']);
  });

  it('writes nothing to the shop until something is set', () => {
    expect(definitionToLayout(withChromeSections(bare))).toEqual(definitionToLayout(bare));
  });

  it('still agrees with the live layout, so the shop keeps the published document', () => {
    const layout = resolveLayoutSettings({}, 'qamar');
    const doc = withChromeSections(layoutToDefinition(layout));
    expect(publishedDocumentAgrees(doc, layout, 'qamar')).toBe(true);
  });

  it('leaves a complete page and a non-home page as they are', () => {
    const out = withChromeSections(bare);
    expect(withChromeSections(out)).toBe(out);
    const page = { ...bare, pageKey: 'cart' };
    expect(withChromeSections(page)).toBe(page);
  });
});
