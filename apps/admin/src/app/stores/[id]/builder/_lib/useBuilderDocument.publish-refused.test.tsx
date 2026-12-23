// @vitest-environment jsdom
/**
 * Register 3696 (editor finds): after a refused publish the draft IS saved, yet the top bar said «Not saved»
 * and the server's reason showed only for two error codes. The hook now says a publish was refused.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PageDefinition } from '@ebda/shared';

const apiPost = vi.fn(async () => ({
  data: null,
  error: {
    code: 'INVALID_DEFINITION',
    message: 'no',
    details: { errors: [{ path: 'sections.0', code: 'X', messageEn: 'why', messageAr: 'ليه' }] },
  },
}));
const doc = {
  schemaVersion: 1,
  pageKey: 'home',
  sectionGroups: { header: [], footer: [] },
  sections: [],
  siteSettings: {},
} as unknown as PageDefinition;

vi.mock('../../../../../lib/api', () => ({
  apiGet: async () => ({
    data: { rev: 1, definition: doc, source: 'draft', draftRev: 1, publishedRev: null },
    error: null,
  }),
  apiPut: async () => ({ data: { rev: 2, warnings: [] }, error: null }),
  apiPost: () => apiPost(),
}));

import { useBuilderDocument } from './useBuilderDocument';

afterEach(cleanup);

describe('a refused publish', () => {
  it('is reported as refused with the reasons, and the next saved edit clears it', async () => {
    const h = renderHook(() => useBuilderDocument('s1'));
    await waitFor(() => expect(h.result.current.saveState).toBe('saved'));
    // 385: the empty stored document still opens with a header and footer to edit, and is not «unsaved»
    expect(h.result.current.doc!.sectionGroups.header.map(n => n.type)).toEqual(['header']);
    expect(h.result.current.doc!.sectionGroups.footer.map(n => n.type)).toEqual(['footer']);
    expect(h.result.current.dirty).toBe(false);
    await act(async () => void (await h.result.current.publish()));
    expect(h.result.current.publishRefused).toBe(true);
    expect(h.result.current.errors.map(e => e.messageEn)).toEqual(['why']);
    act(() => h.result.current.patchDocument(d => ({ ...d, siteSettings: { x: 1 } })));
    await act(async () => void (await h.result.current.saveDraftNow()));
    expect(h.result.current.publishRefused).toBe(false);
  });

  // the editor is too heavy to mount: its top bar and banner are read
  it('the editor shows its own status text and every reason for it', () => {
    const src = readFileSync(join(__dirname, '../_components/BuilderEditor.tsx'), 'utf8');
    expect(src).toContain("b.publishRefused ? t('status.notPublished')");
    expect(src).toMatch(/publishBlockers = b\.publishRefused\s*\?\s*b\.errors/);
  });
});
