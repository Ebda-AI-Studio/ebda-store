import { describe, it, expect } from 'vitest';
import { tagExternalScriptEvent } from '../utils/sentry-external-script-tag';
import { scrubSentryEvent } from '../utils/sentry-url-scrub';

// Pinned literally: Sentry alert rules and saved searches filter on this exact tag.
const TAG = { script_origin: 'external' };

const event = (filenames: Array<string | undefined>, tags?: Record<string, unknown>) => ({
  exception: {
    values: [
      { stacktrace: { frames: filenames.map((filename, i) => ({ filename, lineno: i + 1 })) } },
    ],
  },
  ...(tags ? { tags } : {}),
});

describe('tagExternalScriptEvent', () => {
  it('tags the EBDA-ADMIN-2 shape (every frame <anonymous>)', () => {
    const out = tagExternalScriptEvent(event(['<anonymous>', '<anonymous>']));
    expect(out.tags).toEqual(TAG);
  });

  it('tags browser-extension frames and keeps existing tags', () => {
    const out = tagExternalScriptEvent(
      event(['chrome-extension://abc/content.js', 'moz-extension://x/a.js'], { area: 'products' })
    );
    expect(out.tags).toEqual({
      area: 'products',
      ...TAG,
    });
  });

  it("tags Safari's masked extension frames (webkit-masked-url)", () => {
    const out = tagExternalScriptEvent(event(['webkit-masked-url://hidden/', '<anonymous>']));
    expect(out.tags).toEqual(TAG);
  });

  it('leaves an event with ONE frame in a shipped chunk untagged', () => {
    const e = event(['<anonymous>', 'app:///_next/static/chunks/2z79i_s78-0t3.js']);
    expect(tagExternalScriptEvent(e)).toBe(e);
  });

  it('leaves page-path, missing-filename and frameless events untagged', () => {
    for (const e of [event(['app:///products']), event([undefined]), event([]), {}]) {
      expect(tagExternalScriptEvent(e)).toBe(e);
    }
  });

  it('never drops an event: the tagged event keeps its exception and frames', () => {
    const original = event(['<anonymous>', '<anonymous>']);
    const out = tagExternalScriptEvent(original);
    expect(out).toMatchObject({
      exception: original.exception,
      tags: TAG,
    });
    expect(out.exception.values[0].stacktrace.frames).toHaveLength(2);
  });

  it('the tag survives scrubSentryEvent, in the beforeSend order the apps use', () => {
    const out = scrubSentryEvent(
      tagExternalScriptEvent(event(['<anonymous>'], { area: 'products' }))
    );
    expect(out.tags).toMatchObject({
      area: 'products',
      ...TAG,
    });
  });
});
