// @vitest-environment jsdom
/**
 * After a failed draft write the server's content is UNKNOWN. The real hook runs against a small in-memory server with
 * revisions, which changes its state even when the answer is lost (as a dropped response does): a Save or Publish after Undo
 * must WRITE the document on screen with the revision check, never report "saved" on an assumption.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { PageDefinition } from '@ebda/shared';

const server = {
  rev: 1,
  draft: null as PageDefinition | null,
  live: null as PageDefinition | null,
  publishedRev: null as number | null,
  failNext: null as null | 'refused' | 'lost' | 'invalid',
  failPublish: false,
  posts: 0,
  puts: 0,
};
const conflictBody = () => ({
  data: null,
  error: {
    code: 'REV_CONFLICT',
    message: 'conflict',
    details: {
      latest: { rev: server.rev, definition: server.draft, publishedRev: server.publishedRev },
    },
  },
});
const apiGet = vi.fn(async () => ({
  data: {
    rev: server.rev,
    definition: server.draft,
    source: 'draft',
    draftRev: server.rev,
    publishedRev: server.publishedRev,
  },
  error: null,
}));
const apiPut = vi.fn(
  async (_url: string, body: { baseRev: number; definition: PageDefinition }) => {
    server.puts++;
    const fail = server.failNext;
    server.failNext = null;
    if (fail === 'refused') return { data: null, error: { code: 'NETWORK', message: 'offline' } };
    // a refusal that carries field errors (the server named the slide and field it did not accept)
    if (fail === 'invalid')
      return {
        data: null,
        error: {
          code: 'INVALID_DEFINITION',
          message: 'invalid',
          details: {
            errors: [{ code: 'SCHEMA', path: 'sections.0', messageEn: 'bad', messageAr: 'غلط' }],
          },
        },
      };
    if (body.baseRev !== server.rev) return conflictBody();
    server.draft = body.definition;
    server.rev++;
    // the write reached the server; its answer never came back
    if (fail === 'lost') return { data: null, error: { code: 'NETWORK', message: 'lost' } };
    return { data: { rev: server.rev, warnings: [] }, error: null };
  }
);
const apiPost = vi.fn(async (_url: string, body: { baseRev: number }) => {
  server.posts++;
  if (server.failPublish) {
    server.failPublish = false;
    return { data: null, error: { code: 'NETWORK', message: 'offline' } };
  }
  if (body.baseRev !== server.rev) return conflictBody();
  server.live = server.draft;
  server.publishedRev = server.rev;
  return { data: { rev: server.rev }, error: null };
});
vi.mock('../../../../../lib/api', () => ({
  apiGet: (...a: unknown[]) => (apiGet as (...x: unknown[]) => unknown)(...a),
  apiPost: (...a: unknown[]) => (apiPost as (...x: unknown[]) => unknown)(...a),
  apiPut: (...a: unknown[]) => (apiPut as (...x: unknown[]) => unknown)(...a),
}));

import { useBuilderDocument } from './useBuilderDocument';

const doc = (n: number): PageDefinition => ({
  schemaVersion: 1,
  pageKey: 'home',
  sectionGroups: { header: [], footer: [] },
  sections: [{ id: 'hero', type: 'hero', settings: { n } }],
  siteSettings: {},
});
const n = (d: PageDefinition | null) => (d?.sections[0]?.settings as { n?: number } | undefined)?.n;

beforeEach(() => {
  server.rev = 1;
  server.draft = doc(0);
  server.live = null;
  server.publishedRev = null;
  server.failNext = null;
  server.puts = 0;
  server.posts = 0;
  server.failPublish = false;
  vi.clearAllMocks();
});
afterEach(cleanup);

async function open() {
  const h = renderHook(() => useBuilderDocument('s1'));
  await waitFor(() => expect(h.result.current.saveState).toBe('saved'));
  return h;
}

describe('save and publish after a failed draft write, then Undo', () => {
  it('the original stuck error: the write was refused, Undo, Save WRITES and clears the error', async () => {
    const h = await open();
    server.failNext = 'refused';
    act(() => h.result.current.patchDocument(d => ({ ...d, sections: doc(1).sections })));
    await act(async () => void (await h.result.current.saveDraftNow()));
    expect(h.result.current.saveState).toBe('error');
    act(() => h.result.current.undo());
    server.puts = 0;

    let ok = false;
    await act(async () => {
      ok = await h.result.current.saveDraftNow();
    });
    expect(ok).toBe(true);
    expect(server.puts).toBe(1); // it WROTE; it did not claim "saved"
    expect(n(server.draft)).toBe(0);
    expect(h.result.current.saveState).toBe('saved');
  });

  it('the write reached the server but its answer was lost: Undo, Save is a visible conflict, never "saved"', async () => {
    const h = await open();
    server.failNext = 'lost';
    act(() => h.result.current.patchDocument(d => ({ ...d, sections: doc(1).sections })));
    await act(async () => void (await h.result.current.saveDraftNow()));
    expect(h.result.current.saveState).toBe('error');
    expect(n(server.draft)).toBe(1); // the server holds the choice this tab will undo
    act(() => h.result.current.undo());

    let ok = true;
    await act(async () => {
      ok = await h.result.current.saveDraftNow();
    });
    expect(ok).toBe(false);
    expect(h.result.current.saveState).toBe('conflict');
  });

  it('another tab saved (conflict), "keep mine" fails on the network, Undo, Publish: nothing of the other tab goes live', async () => {
    const h = await open();
    act(() => h.result.current.patchDocument(d => ({ ...d, sections: doc(1).sections })));
    server.draft = doc(7); // the other tab's save
    server.rev = 2;
    await act(async () => void (await h.result.current.saveDraftNow()));
    expect(h.result.current.saveState).toBe('conflict');
    server.failNext = 'refused';
    await act(async () => void (await h.result.current.keepMine()));
    expect(h.result.current.saveState).toBe('error');
    act(() => h.result.current.undo());

    let out = '';
    await act(async () => {
      out = await h.result.current.publish();
    });
    // the document on screen is written (with the revision check) and published; never the other tab's
    expect(out).toBe('ok');
    expect(n(server.live)).toBe(0);
    expect(n(server.live)).toBe(n(h.result.current.doc));
  });

  it('a Save after Undo that succeeds also clears the old field errors (they came with a refusal that named a field)', async () => {
    const h = await open();
    server.failNext = 'invalid';
    act(() => h.result.current.patchDocument(d => ({ ...d, sections: doc(1).sections })));
    await act(async () => void (await h.result.current.saveDraftNow()));
    expect(h.result.current.errors).toHaveLength(1); // the refusal really carried field errors
    act(() => h.result.current.undo());
    await act(async () => void (await h.result.current.saveDraftNow()));
    expect(h.result.current.errors).toEqual([]);
    expect(h.result.current.saveState).toBe('saved');
  });

  it('a failed publish request: the next Publish sends the request again, it does not stay stuck', async () => {
    const h = await open();
    server.failPublish = true;
    let out = '';
    await act(async () => {
      out = await h.result.current.publish();
    });
    expect(out).toBe('failed');
    expect(server.posts).toBe(1);
    await act(async () => {
      out = await h.result.current.publish();
    });
    expect(server.posts).toBe(2); // it SENT it (before: nothing was sent and the answer was "failed" again)
    expect(out).toBe('ok');
    expect(n(server.live)).toBe(0);
  });
});
