import { describe, expect, it } from 'vitest';
import { THEME_SETTINGS_SCHEMA } from '@ebda/shared';
import { placementOf } from './theme-panel-model';

/** G3 point 5: the price colour switch (accent or text colour) already exists; it is found with the cards. */
describe('price colour in the Theme panel', () => {
  it('is one select, accent or text, and sits in the cards group, not behind Advanced', () => {
    const def = THEME_SETTINGS_SCHEMA.flatMap(g => g.settings).find(s => s.id === 'priceColour');
    expect(def?.type).toBe('select');
    expect(def?.options?.map(o => o.value)).toEqual(['accent', 'text']);
    expect(placementOf('priceColour')).toBe('cards');
  });
});
