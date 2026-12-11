/**
 * Tags Sentry events whose EVERY stack frame comes from a script outside our
 * bundle: code run from a string (`<anonymous>`: a DevTools paste, a
 * bookmarklet, a browser-automation `evaluate`) or a browser-extension file.
 *
 * Why (EBDA-ADMIN-2, 2026-12-11): `ReferenceError: fasle is not defined` on
 * /stores/:id/products. Both frames were `<anonymous>:2:15` / `<anonymous>:20:3`
 * and the word appears nowhere in the release that was live (02970613) or in
 * main. It reported under the page's transaction exactly like a bug of ours.
 *
 * The event is TAGGED, never dropped (`script_origin:external`), so it stays
 * visible and can be filtered or alerted on separately. This is separate from
 * `isHostInjectedScriptEvent`, which drops iOS-browser injected-script events
 * but deliberately does NOT drop `<anonymous>`-only ones (issue 2008:
 * provenance unknown). The two filters don't overlap.
 *
 * Narrow on purpose: one frame in a shipped chunk, a page path, or a frame
 * with no filename keeps the event untagged.
 *
 * The tag is a hint, not proof: code our page itself runs from a string (a
 * third-party loader using `eval`/`new Function`) also shows as `<anonymous>`.
 * Don't mute alerts on this tag alone.
 */

interface FrameLike {
  filename?: string;
  abs_path?: string;
}
interface EventLike {
  exception?: { values?: Array<{ stacktrace?: { frames?: FrameLike[] } }> };
  tags?: Record<string, unknown>;
}

const EXTERNAL_SCRIPT_TAG = 'script_origin';
const EXTERNAL_SCRIPT_TAG_VALUE = 'external';

const EXTENSION_SCHEME =
  /^(chrome-extension|moz-extension|safari-extension|safari-web-extension|webkit-masked-url):\/\//i;

function isExternalFrame(frame: FrameLike): boolean {
  const name = frame.filename || frame.abs_path || '';
  if (!name) return false;
  return name === '<anonymous>' || EXTENSION_SCHEME.test(name);
}

/** True when the event has frames and every one of them is outside our bundle. */
function isExternalScriptEvent(event: EventLike): boolean {
  const frames = (event.exception?.values ?? []).flatMap(v => v.stacktrace?.frames ?? []);
  return frames.length > 0 && frames.every(isExternalFrame);
}

/** Sentry `beforeSend` step: adds `script_origin:external` to such events. Never drops one. */
export function tagExternalScriptEvent<T extends EventLike>(event: T): T {
  if (!isExternalScriptEvent(event)) return event;
  return { ...event, tags: { ...event.tags, [EXTERNAL_SCRIPT_TAG]: EXTERNAL_SCRIPT_TAG_VALUE } };
}
