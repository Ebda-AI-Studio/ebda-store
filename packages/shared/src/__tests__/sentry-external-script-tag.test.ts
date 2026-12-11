import { describe, it, expect } from 'vitest';
import {
  isExternalScriptEvent,
  tagExternalScriptEvent,
} from '../utils/sentry-external-script-tag';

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
    expect(out.tags).toEqual({ script_origin: 'external' });
  });

  it('tags browser-extension frames and keeps existing tags', () => {
    const out = tagExternalScriptEvent(
      event(['chrome-extension://abc/content.js', 'moz-extension://x/a.js'], { area: 'products' })
    );
    expect(out.tags).toEqual({ area: 'products', script_origin: 'external' });
  });

  it('leaves an event with ONE frame in a shipped chunk untagged', () => {
    const e = event(['<anonymous>', 'app:///_next/static/chunks/2z79i_s78-0t3.js']);
    expect(tagExternalScriptEvent(e)).toBe(e);
  });

  it('leaves page-path, missing-filename and frameless events untagged', () => {
    expect(isExternalScriptEvent(event(['app:///products']))).toBe(false);
    expect(isExternalScriptEvent(event([undefined]))).toBe(false);
    expect(isExternalScriptEvent(event([]))).toBe(false);
    expect(isExternalScriptEvent({})).toBe(false);
  });

  it('never drops an event', () => {
    expect(tagExternalScriptEvent(event(['<anonymous>']))).not.toBeNull();
  });
});
