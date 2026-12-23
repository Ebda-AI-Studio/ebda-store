// @vitest-environment jsdom
/**
 * Register 3842: a publish answered 409 NO_DRAFT put «Published» on screen while nothing changed on the shop.
 * «Published» is only for a publish the server confirmed; this answer says nothing was published.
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

let saveFails = false;
const posts = vi.fn();
vi.mock('../../../../../lib/api', () => ({
  apiGet: async () => ({
    data: { rev: 1, definition: doc, source: 'published', draftRev: null, publishedRev: 1 },
    error: null,
  }),
  apiPut: async () =>
    saveFails
      ? { data: null, error: { code: 'NETWORK', message: 'offline' } }
      : { data: { rev: 2, warnings: [] }, error: null },
  apiPost: async () => {
    posts();
    return {
      data: null,
      error: { code: 'NO_DRAFT', message: 'There is no draft to publish.' },
    };
  },
}));

import { useBuilderDocument } from './useBuilderDocument';

afterEach(cleanup);

describe('a publish the server had no draft for', () => {
  it("answers 'nothing', never 'ok', and leaves nothing looking broken", async () => {
    const h = renderHook(() => useBuilderDocument('s1'));
    await waitFor(() => expect(h.result.current.saveState).toBe('saved'));
    let out = '';
    await act(async () => {
      out = await h.result.current.publish();
    });
    expect(out).toBe('nothing');
    expect(h.result.current.saveState).toBe('saved');
    expect(h.result.current.publishRefused).toBe(false);
  });

  // «Your draft is saved» would be false here: the save is what failed
  it("answers 'unsaved' when the pending change cannot be saved: nothing is sent and the change stays", async () => {
    const h = renderHook(() => useBuilderDocument('s1'));
    await waitFor(() => expect(h.result.current.saveState).toBe('saved'));
    saveFails = true;
    posts.mockClear();
    act(() => h.result.current.patchDocument(d => ({ ...d, siteSettings: { x: 1 } })));
    let out = '';
    await act(async () => {
      out = await h.result.current.publish();
    });
    saveFails = false;
    expect(out).toBe('unsaved');
    expect(posts).not.toHaveBeenCalled();
    expect(h.result.current.doc!.siteSettings).toEqual({ x: 1 });
    expect(h.result.current.dirty).toBe(true);
  });

  // the editor is too heavy to mount: its publish step is read
  it('the editor says nothing was published, and shows «Published» only for ok', () => {
    const src = readFileSync(join(__dirname, '../_components/BuilderEditor.tsx'), 'utf8');
    const start = src.indexOf('const publish = async () => {');
    const body = src.slice(start, src.indexOf('\n  };', start));
    expect(body).toMatch(/if \(r === 'ok'\) \{\s*toastSuccess\(t\(publishedMessageKey/);
    expect(body).toMatch(/r === 'nothing'[\s\S]*t\('nothingToPublish'\)/);
    expect(body).toMatch(/r === 'unsaved'[\s\S]*t\('publishNotSaved'\)/);
  });
});
