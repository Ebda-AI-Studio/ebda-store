// An interrupted publish is finished value by value (services/page-publish-parts.ts): the next press writes what the store
// still holds from before that publish, and keeps anything that changed since. The layout half is driven on a Durable Object
// in apps/api/workers-do/page-publish-half-done.test.ts; this covers theme, typography, header / footer and logo.
import { describe, it, expect } from 'vitest';
import { layoutToDefinition, resolveLayoutSettings, type PageDefinition } from '@ebda/shared';
import {
  publishedColumns,
  replacedParts,
  unfinishedColumns,
} from '@api/services/page-publish-parts';

const BASE = layoutToDefinition(resolveLayoutSettings({}, 'qamar'));
const DEFINITION = {
  ...BASE,
  theme: { primaryColor: '#111111' },
  typography: { zones: { header: { family: 'Cairo' } } },
  chrome: {
    navMenu: [{ label: 'Shop', href: '/products' }],
    logo: 'https://media.ebda.app/new-logo.png',
  },
} as unknown as PageDefinition;

const BEFORE = {
  layoutSettings: publishedColumns({}, BASE).layoutSettings,
  theme: { primaryColor: '#000000' },
  typography: { fonts: [], zones: {} },
  settings: { contact: { phone: '010' }, navMenu: [{ label: 'Old', href: '/old' }] },
  logo: 'https://media.ebda.app/old-logo.png',
};
const WRITTEN = publishedColumns(BEFORE, DEFINITION);
const AFTER = { ...BEFORE, ...WRITTEN };
const REPLACED = replacedParts(BEFORE, DEFINITION);
const COLUMNS = ['theme', 'typography', 'settings', 'logo'] as const;

describe('finishing an interrupted publish', () => {
  it.each(COLUMNS)('writes %s when the publish stopped before it', column => {
    const live = { ...AFTER, [column]: BEFORE[column] };
    expect(unfinishedColumns(live, DEFINITION, REPLACED)).toEqual({ [column]: WRITTEN[column] });
  });

  it('has nothing to write once every value is written', () => {
    expect(unfinishedColumns(AFTER, DEFINITION, REPLACED)).toBeNull();
  });

  it.each([
    ['theme', { primaryColor: '#222222' }],
    ['typography', { fonts: [], zones: { header: { family: 'Tajawal' } } }],
    ['settings', { ...BEFORE.settings, navMenu: [{ label: 'Later', href: '/later' }] }],
    ['logo', 'https://media.ebda.app/later-logo.png'],
  ] as const)('keeps a %s value that changed since', (column, later) => {
    const out = unfinishedColumns({ ...BEFORE, [column]: later }, DEFINITION, REPLACED);
    expect(Object.keys(out ?? {}).sort()).toEqual(COLUMNS.filter(c => c !== column).sort());
  });
});
