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
  failPublish: null as null | 'network' | 'lost' | 'invalid',
  posts: 0,
  puts: 0,
};
const conflictBody = () => ({
  data: null,
  error: {
    code: 'REV_CONFLICT',
    message: 'conflict',
    details: {
      latest: {
        rev: server.rev,
        definition: server.draft ?? server.live,
        publishedRev: server.publishedRev,
      },
    },
  },
});
const apiGet = vi.fn(async () => ({
  data: {
    rev: server.rev,
    definition: server.draft ?? server.live,
    source: server.draft ? 'draft' : 'published',
    draftRev: server.draft ? server.rev : null,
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
  const fail = server.failPublish;
  server.failPublish = null;
  if (fail === 'network') return { data: null, error: { code: 'NETWORK', message: 'offline' } };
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
  // like the real server: publishing PROMOTES the draft, so there is none left, and a press that finds none answers 409 NO_DRAFT
  if (!server.draft)
    return {
      data: null,
      error: { code: 'NO_DRAFT', message: 'There is no draft to publish.' },
    };
  server.live = server.draft;
  server.draft = null;
  server.publishedRev = server.rev;
  // the publish reached the server; its answer never came back
  if (fail === 'lost') return { data: null, error: { code: 'NETWORK', message: 'lost' } };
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
  server.failPublish = null;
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

  // A refused publish leaves the SAVED draft saved (nothing counts as unsaved) and the next Publish sends again.
  const editAndSave = async (h: Awaited<ReturnType<typeof open>>) => {
    act(() => h.result.current.patchDocument(d => ({ ...d, sections: doc(1).sections })));
    await act(async () => void (await h.result.current.saveDraftNow()));
    expect(h.result.current.dirty).toBe(false);
  };
  const publishOnce = async (h: Awaited<ReturnType<typeof open>>) => {
    let out = '';
    await act(async () => {
      out = await h.result.current.publish();
    });
    return out;
  };

  it.each(['invalid', 'network', 'lost'] as const)(
    'a publish refused by %s: the draft stays saved (no unsaved warning) and Publish again SENDS a second request',
    async how => {
      const h = await open();
      await editAndSave(h);
      server.failPublish = how;
      // a refusal that names fields is 'blocked' (no «try again» message); one that does not is 'failed'
      expect(await publishOnce(h)).toBe(how === 'invalid' ? 'blocked' : 'failed');
      expect(server.posts).toBe(1);
      expect(h.result.current.dirty).toBe(false); // leaving now must not warn: the server holds everything
      expect(await publishOnce(h)).toBe('ok');
      expect(server.posts).toBe(2); // it SENT it (before: nothing was sent and the answer was "failed" again)
      expect(n(server.live)).toBe(1);
      expect(h.result.current.dirty).toBe(false);
      expect(h.result.current.saveState).toBe('saved');
    }
  );

  it('a failed publish with nothing edited: Publish again still sends', async () => {
    const h = await open();
    server.failPublish = 'network';
    expect(await publishOnce(h)).toBe('failed');
    expect(await publishOnce(h)).toBe('ok');
    expect(server.posts).toBe(2);
  });

  it('a real edit after the failed publish IS unsaved, and the next Publish writes it first', async () => {
    const h = await open();
    await editAndSave(h);
    server.failPublish = 'invalid';
    expect(await publishOnce(h)).toBe('blocked');
    act(() => h.result.current.patchDocument(d => ({ ...d, sections: doc(2).sections })));
    expect(h.result.current.dirty).toBe(true);
    expect(await publishOnce(h)).toBe('ok');
    expect(n(server.live)).toBe(2);
  });

  it('after a lost press, a different published revision is "nothing", never "ok"', async () => {
    const h = await open();
    server.failPublish = 'network';
    expect(await publishOnce(h)).toBe('failed');
    server.draft = null; // no draft, and what is live is another revision
    server.publishedRev = server.rev - 1;
    expect(await publishOnce(h)).toBe('nothing');
  });

  it('a lost press whose state cannot be read stays "failed", and the next press asks again', async () => {
    const h = await open();
    await editAndSave(h);
    server.failPublish = 'lost';
    expect(await publishOnce(h)).toBe('failed');
    apiGet.mockResolvedValueOnce({ data: null, error: { code: 'NETWORK' } } as never);
    expect(await publishOnce(h)).toBe('failed');
    expect(await publishOnce(h)).toBe('ok');
  });
});
