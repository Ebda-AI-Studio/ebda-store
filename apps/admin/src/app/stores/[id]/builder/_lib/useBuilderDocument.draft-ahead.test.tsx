// @vitest-environment jsdom
/**
 * «Your store shows it only after you press Publish» is true only while a draft is newer than the live page: not on a page
 * opened with no draft (published or layout source), and not right after publishing.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PageDefinition } from '@ebda/shared';

const doc = {
  schemaVersion: 1,
  pageKey: 'home',
  sectionGroups: { header: [], footer: [] },
  sections: [],
  siteSettings: {},
} as unknown as PageDefinition;

let page: { source: string; draftRev: number | null; publishedRev: number | null };
vi.mock('../../../../../lib/api', () => ({
  apiGet: async () => ({ data: { rev: 3, definition: doc, ...page }, error: null }),
  apiPut: async () => ({ data: { rev: 4, warnings: [] }, error: null }),
  apiPost: async () => ({ data: { rev: 4 }, error: null }),
}));

import { useBuilderDocument } from './useBuilderDocument';

afterEach(cleanup);

async function open(state: typeof page) {
  page = state;
  const h = renderHook(() => useBuilderDocument('s1'));
  await waitFor(() => expect(h.result.current.saveState).toBe('saved'));
  return h;
}

describe('is a draft newer than the live page', () => {
  it.each([
    ['a published page with no draft', 'published', null, 3, false],
    ['a page never edited (layout)', 'layout', null, null, false],
    ['a draft after the last publish', 'draft', 3, 2, true],
    ['a draft on a page never published', 'draft', 1, null, true],
    ['a draft left behind by a later publish', 'draft', 2, 3, false],
  ] as const)('%s', async (_name, source, draftRev, publishedRev, ahead) => {
    const h = await open({ source, draftRev, publishedRev });
    expect(h.result.current.draftAhead).toBe(ahead);
  });

  it('is after a save and no longer after publishing', async () => {
    const h = await open({ source: 'published', draftRev: null, publishedRev: 3 });
    act(() => h.result.current.patchDocument(d => ({ ...d, siteSettings: { x: 1 } })));
    await act(async () => {
      await h.result.current.saveDraftNow();
    });
    expect(h.result.current.draftAhead).toBe(true);
    await act(async () => {
      await h.result.current.publish();
    });
    expect(h.result.current.draftAhead).toBe(false);
  });

  // the editor is too heavy to mount: what it hands the status line is read
  it('the editor gives the status line its hint only then', () => {
    const src = readFileSync(join(__dirname, '../_components/BuilderEditor.tsx'), 'utf8');
    expect(src).toMatch(/hint=\{b\.draftAhead \? t\('status\.savedHint'\) : undefined\}/);
  });
});
