/// <reference lib="dom" />
/* eslint-disable @typescript-eslint/no-explicit-any -- third-party globals (fbq, posthog) have no types here */
/**
 * Browser runtime for Ebda's own acquisition tracking (marketing site + store.ebda.app signup).
 * Framework-free so the static marketing export and the Next admin share one implementation.
 *
 * The rule it enforces: NOTHING loads or fires before the visitor consented.
 *   - no consent decision yet  -> no script, no cookie besides the consent cookie itself;
 *                                 events are held in memory (max 20) for the banner answer
 *   - declined                 -> nothing, held events dropped
 *   - analytics allowed        -> PostHog (named instance `ebda`, shared across *.ebda.app)
 *   - marketing allowed        -> Meta Pixel + first-touch attribution cookie
 * No pixel id / PostHog key configured -> that provider never loads, no error.
 */
import { CONSENT_UI } from './consent-ui';
import { BRAND } from '../brand';
import {
  EBDA_CONSENT_COOKIE,
  EBDA_CONSENT_EVENT,
  EBDA_CONSENT_MAX_AGE_DAYS,
  hasAnyConsent,
  parseConsent,
  serializeConsent,
  type EbdaConsent,
} from './consent';
import {
  EBDA_ATTRIBUTION_COOKIE,
  EBDA_ATTRIBUTION_MAX_AGE_DAYS,
  META_FBC_COOKIE,
  META_FBP_COOKIE,
  captureAttribution,
  parseAttribution,
  serializeAttribution,
} from './attribution';
import { EBDA_FUNNEL, type FunnelStep, type SignupTracking } from './funnel';
// Relative (not the barrel): this subpath stays a small, pure browser module.
import {
  pageBlockedForThirdParties,
  pageCarriesSigninCredential,
  scrubPostHogCapture,
  urlCarriesSensitiveQuery,
} from '../utils/sentry-url-scrub';

export interface TrackerConfig {
  /** Public Meta Pixel id (NEXT_PUBLIC_EBDA_META_PIXEL_ID). Empty -> Meta never loads. */
  metaPixelId?: string;
  /** Public PostHog project key (NEXT_PUBLIC_POSTHOG_KEY). Empty -> PostHog never loads. */
  posthogKey?: string;
  /** PostHog ingest host, default EU cloud. */
  posthogHost?: string;
  /** Where the banner links for details. */
  privacyUrl?: string;
}

export interface TrackOptions {
  /** Meta dedup id; pass the SAME id the server sends for the matching Conversions API event. */
  eventId?: string;
  props?: Record<string, unknown>;
}

export interface Tracker {
  /** Current consent, or null when the visitor has not decided. */
  consent(): EbdaConsent | null;
  /** Read consent and load whatever it allows. Safe to call more than once. */
  start(): void;
  /** Record a banner answer: writes the cookie, loads providers, replays held events. */
  setConsent(c: { analytics: boolean; marketing: boolean }): void;
  track(step: FunnelStep, opts?: TrackOptions): void;
  pageView(): void;
  /** Attribution + click ids for the signup request; undefined when nothing may be sent. */
  signupPayload(): SignupTracking | undefined;
  /** Show the Arabic/English consent banner (no-op once decided unless `force`). */
  showBanner(force?: boolean): void;
}

const META_SRC = 'https://connect.facebook.net/en_US/fbevents.js';
const PH_INSTANCE = 'ebda';
const MAX_HELD = 20;

interface Held {
  step: FunnelStep;
  opts?: TrackOptions;
}

/**
 * The `; domain=` attribute of the consent/attribution cookies: `.ebda.app` for the platform zone only. NEVER the store zone
 * (`<slug>.myebda.com`, Ruling DOMAINS-1130-B): myebda.com is not a public suffix, so `Domain=.myebda.com` would share one
 * merchant's cookie with every other merchant's storefront. Store-zone and custom-domain hosts get a host-only cookie.
 */
// pq-allow(unused-export): test seam, imported by tests/unit/store-zone-trust.test.ts (the guard reads no test imports)
export function cookieDomain(host: string): string {
  const root = BRAND.domains.marketing;
  return host === root || host.endsWith(`.${root}`) ? `; domain=.${root}` : '';
}

export function readCookie(doc: Document, name: string): string | null {
  const m = doc.cookie.match(new RegExp(`(?:^|; )${name.replace(/[^\w-]/g, '')}=([^;]*)`));
  return m ? m[1] : null;
}

function writeCookie(win: Window, name: string, value: string, days: number): void {
  const secure = win.location.protocol === 'https:' ? '; Secure' : '';
  win.document.cookie = `${name}=${value}; path=/; max-age=${days * 86400}; SameSite=Lax${cookieDomain(win.location.hostname)}${secure}`;
}

/** `https://eu.i.posthog.com` -> `https://eu-assets.i.posthog.com` (where array.js lives). */
export function posthogAssetsHost(apiHost: string): string {
  return apiHost.replace('.i.posthog.com', '-assets.i.posthog.com');
}

/**
 * Personal-data keys. The long words match anywhere in the key (`first_name`, `contact[email]`); the short ones (`q`, `tel`,
 * `search`) only as a whole segment, so `faq`, `quote`, `hotel` or `sequence` no longer silence the pixel (#739 review).
 */
const PIXEL_SENSITIVE_KEY =
  /e[-_]?mail|phone|mobile|whats(app)?|name|address|(?:^|[[\]._-])(?:q|tel|search)(?:$|[[\]._-])/i;
/**
 * Keys whose VALUE is a long opaque or numeric id, never personal data, so the 7+ digit rule skips them: ad click ids, and the
 * campaign ids Meta's own URL parameters carry (`utm_id={{campaign.id}}`, `ad_id`, `adset_id`, `campaign_id`, utm_*). Without
 * this every paid Meta visit was untracked. The `@` and personal-key rules still apply to them.
 */
const CLICK_ID_KEY =
  /^(fbclid|gclid|ttclid|msclkid|wbraid|gbraid|utm_[a-z_]+|ad_id|adset_id|campaign_id|placement|site_source_name)$/i;

function safeDecode(v: string): string {
  // Decode until stable (max 3 passes): `%2540` is a double-encoded `@`.
  let cur = v;
  for (let i = 0; i < 3; i++) {
    let next: string;
    try {
      next = decodeURIComponent(cur.replace(/\+/g, ' '));
    } catch {
      break;
    }
    if (next === cur) break;
    cur = next;
  }
  return cur;
}

/** Arabic-Indic (U+0660-0669) and Persian (U+06F0-06F9) digits -> ASCII, so a phone typed in Arabic digits counts. */
function asciiDigits(v: string): string {
  return v.replace(/[\u0660-\u0669\u06F0-\u06F9]/g, ch => {
    const c = ch.charCodeAt(0);
    return String(c >= 0x06f0 ? c - 0x06f0 : c - 0x0660);
  });
}

/**
 * Meta reads the page URL and referrer itself, so the pixel stays silent on a URL whose query holds
 * personal data. Decided by KEY (e-mail, phone, mobile, tel, whatsapp, name, address, q, search, also
 * nested like contact[email]) and by VALUE (an `@`, or a run of 7+ digits ignoring separators).
 * Exported for tests. Blocking (not rewriting the URL) is deliberate: history.replaceState would
 * change what the visitor sees and the app's own routing state.
 */
// pq-allow(unused-export): exported for unit tests
export function pixelQuerySensitive(search: string | null | undefined): boolean {
  if (!search) return false;
  if (urlCarriesSensitiveQuery(search)) return true;
  for (const pair of search.replace(/^\?/, '').split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    const key = safeDecode(eq < 0 ? pair : pair.slice(0, eq));
    const value = eq < 0 ? '' : safeDecode(pair.slice(eq + 1));
    if (PIXEL_SENSITIVE_KEY.test(key)) return true;
    if (value.includes('@')) return true;
    if (!CLICK_ID_KEY.test(key) && /\d{7,}/.test(asciiDigits(value).replace(/[\s\-.()+_/]/g, '')))
      return true;
  }
  return false;
}

const COPY = CONSENT_UI;

export function createTracker(config: TrackerConfig, win: Window): Tracker {
  const doc = win.document;
  const w = win as any;
  let metaLoaded = false;
  let phStarted = false;
  let phInstance: any = null;
  const phQueue: Array<[string, Record<string, unknown> | undefined]> = [];
  const held: Held[] = [];

  const readConsent = () => parseConsent(readCookie(doc, EBDA_CONSENT_COOKIE));

  function captureNow(): void {
    const next = captureAttribution({
      search: win.location.search,
      pathname: win.location.pathname,
      referrer: doc.referrer,
      now: Date.now(),
      existing: parseAttribution(readCookie(doc, EBDA_ATTRIBUTION_COOKIE)),
    });
    if (next) {
      writeCookie(
        win,
        EBDA_ATTRIBUTION_COOKIE,
        serializeAttribution(next),
        EBDA_ATTRIBUTION_MAX_AGE_DAYS
      );
      // Meta's own cookie, so the pixel and the server event agree on the click.
      if (next.fbc) writeCookie(win, META_FBC_COOKIE, next.fbc, EBDA_ATTRIBUTION_MAX_AGE_DAYS);
    }
  }

  /**
   * The Meta pixel reads the page URL itself and sends it to Meta, so it neither loads nor fires
   * on a URL carrying a typed term, an email, a phone or a one-time token (`/verify-email?token=`,
   * Ruling PIXEL-CONSENT-1). The server-side Conversions API event for the same step still goes.
   */
  const urlBlockedForPixel = () => {
    if (pixelQuerySensitive(win.location.search)) return true;
    // the emailed verify / reset pages, and a credential in the #fragment (the one-time links carry it there)
    if (pageBlockedForThirdParties(win.location)) return true;
    // fbevents also reads the referrer (`rl`) and sends it on EVERY event, including later SPA routes (document.referrer
    // does not change on pushState), so a sensitive landing referrer keeps the pixel silent for the whole visit: on purpose.
    try {
      const ref = doc.referrer;
      return !!ref && pixelQuerySensitive(new URL(ref).search);
    } catch {
      return false;
    }
  };

  function loadMeta(): void {
    if (metaLoaded || !config.metaPixelId || urlBlockedForPixel()) return;
    metaLoaded = true;
    if (!w.fbq) {
      const n: any = function (...args: unknown[]) {
        if (n.callMethod) n.callMethod(...args);
        else n.queue.push(args);
      };
      w.fbq = n;
      if (!w._fbq) w._fbq = n;
      n.push = n;
      n.loaded = true;
      n.version = '2.0';
      n.queue = [];
      const s = doc.createElement('script');
      s.async = true;
      s.src = META_SRC;
      doc.head.appendChild(s);
    }
    // Our tracker is the ONLY PageView sender: fbevents would otherwise auto-fire on history.pushState,
    // bypassing the URL gate above and double counting every route change. Set before init.
    w.fbq.disablePushState = true;
    w.fbq.allowDuplicatePageViews = false;
    // No automatic button-click / microdata events (they would scrape page content), and no
    // advanced matching: init takes the id only, never an email or phone.
    w.fbq('set', 'autoConfig', false, config.metaPixelId);
    w.fbq('consent', 'grant');
    w.fbq('init', config.metaPixelId);
  }

  function flushPh(): void {
    if (!phInstance) return;
    while (phQueue.length) {
      const [name, props] = phQueue.shift()!;
      phInstance.capture(name, props);
    }
  }

  /**
   * Analytics and session capture read the page address too: stay off the emailed sign-in pages and any page whose address
   * carries a credential in its #fragment (a query is scrubbed, not blocked: a payment return keeps its analytics).
   */
  const analyticsBlocked = () => pageCarriesSigninCredential(win.location);

  function loadPostHog(): void {
    if (phStarted || !config.posthogKey) return;
    // Not "started" when blocked, so a later clean page can still load it.
    if (analyticsBlocked()) return;
    phStarted = true;
    const host = config.posthogHost || 'https://eu.i.posthog.com';
    const s = doc.createElement('script');
    s.async = true;
    s.src = `${posthogAssetsHost(host)}/static/array.js`;
    s.onload = () => {
      try {
        phInstance = w.posthog.init(
          config.posthogKey,
          {
            api_host: host,
            ip: false,
            // Funnel stitching across ebda.app -> store.ebda.app.
            cross_subdomain_cookie: true,
            persistence: 'localStorage+cookie',
            capture_pageview: 'history_change',
            disable_session_recording: true,
            respect_dnt: true,
            // Free-text query values (?q=, ?search=, ?email=, ?phone=) never leave in a capture.
            before_send: scrubPostHogCapture,
          },
          PH_INSTANCE
        );
        flushPh();
      } catch {
        phQueue.length = 0;
      }
    };
    s.onerror = () => {
      phQueue.length = 0;
    };
    doc.head.appendChild(s);
  }

  function fire(step: FunnelStep, opts: TrackOptions | undefined, c: EbdaConsent): void {
    const def = EBDA_FUNNEL[step];
    if (c.marketing && config.metaPixelId && w.fbq && !urlBlockedForPixel()) {
      w.fbq(
        def.metaCustom ? 'trackCustom' : 'track',
        def.meta,
        opts?.props ?? {},
        opts?.eventId ? { eventID: opts.eventId } : undefined
      );
    }
    // The $pageview is posthog's own (history_change); do not double count it.
    if (c.analytics && config.posthogKey && step !== 'page_view' && !analyticsBlocked()) {
      const props = {
        ...(opts?.props ?? {}),
        ...(opts?.eventId ? { event_id: opts.eventId } : {}),
      };
      if (phInstance) phInstance.capture(def.posthog, props);
      else if (phStarted) phQueue.push([def.posthog, props]);
    }
  }

  function start(): void {
    const c = readConsent();
    if (!hasAnyConsent(c)) return;
    if (c!.marketing || c!.analytics) captureNow();
    if (c!.marketing) loadMeta();
    if (c!.analytics) loadPostHog();
  }

  function track(step: FunnelStep, opts?: TrackOptions): void {
    const c = readConsent();
    if (!c) {
      // Undecided: keep it for the banner answer; never send.
      if (held.length < MAX_HELD) held.push({ step, opts });
      return;
    }
    if (!hasAnyConsent(c)) return;
    start();
    fire(step, opts, c);
  }

  function setConsent(choice: { analytics: boolean; marketing: boolean }): void {
    writeCookie(win, EBDA_CONSENT_COOKIE, serializeConsent(choice), EBDA_CONSENT_MAX_AGE_DAYS);
    try {
      win.dispatchEvent(new CustomEvent(EBDA_CONSENT_EVENT));
    } catch {
      // no CustomEvent (very old browser): listeners re-read the cookie on their next mount
    }
    const c = readConsent();
    const replay = held.splice(0);
    // Marketing withdrawn after the pixel was loaded: fire() already stops on the cookie; also tell the
    // library so it queues nothing further. It is not reloaded on later navigations (start() checks consent).
    if (metaLoaded && !c?.marketing) w.fbq?.('consent', 'revoke');
    if (!hasAnyConsent(c)) return;
    start();
    for (const h of replay) fire(h.step, h.opts, c!);
  }

  function showBanner(force = false): void {
    if (!force && readConsent()) return;
    if (doc.getElementById('ebda-consent')) return;
    const lang = doc.documentElement.lang === 'en' ? 'en' : 'ar';
    const t = COPY[lang];
    const bar = doc.createElement('div');
    bar.id = 'ebda-consent';
    bar.setAttribute('role', 'dialog');
    bar.setAttribute('aria-label', t.label);
    bar.dir = lang === 'ar' ? 'rtl' : 'ltr';
    // COOKIE-UI-1 + design language v2.1 "Cookie bar" (ebda-foundation components.css `.ebda-cookie-bar`, values mirrored here because this
    // tracker is vanilla DOM): a slim bar DOCKED to the bottom edge, full width, never a card. One line on desktop (<= 72px), at most two on a
    // phone (<= 12% of the viewport). Night surface, hairline top, safe-area inset, equal 44px buttons.
    const compact =
      typeof win.matchMedia === 'function' && win.matchMedia('(max-width:600px)').matches;
    bar.style.cssText =
      `position:fixed;inset-inline:0;bottom:0;z-index:2147483000;box-sizing:border-box;display:flex;align-items:center;gap:${compact ? '2px 12px' : '8px 16px'};` +
      `flex-wrap:${compact ? 'wrap' : 'nowrap'};padding:${compact ? '6px 16px' : '12px 24px'};padding-bottom:calc(${compact ? 6 : 12}px + env(safe-area-inset-bottom));` +
      `background:#121415;color:#F3F1EC;border-top:1px solid #2B2D2F;font:${compact ? '12px/16px' : '14px/1.5'} ${BRAND.fonts.stacks.arabic};` +
      // the link's tall target stops at the notice's edge, so it never takes a tap meant for the page's own buttons above
      (compact ? 'overflow:hidden' : '');
    const linkCss = `color:#CBA873;text-decoration:underline;text-underline-offset:3px;background:none;border:0;font:inherit;cursor:pointer`;
    const p = doc.createElement('p');
    // On a phone the sentence sits at the bottom of a 36px box: with the 6px above and 2px below that keeps the link's
    // target 44px inside the notice even when the sentence fits on one line.
    p.style.cssText = `margin:0;${compact ? 'flex:1 1 100%;min-height:36px;display:flex;flex-direction:column;justify-content:flex-end' : 'flex:1 1 auto'}`;
    const sentence = doc.createElement('span');
    sentence.textContent = `${t.text} `;
    p.appendChild(sentence);
    if (config.privacyUrl) {
      const a = doc.createElement('a');
      a.href = config.privacyUrl;
      a.textContent = t.more;
      // 44px target inside the sentence; inline padding leaves the line box as it is. On a phone it reaches up over the text,
      // not down: the buttons sit 2px below and would cover the lower half of it.
      a.style.cssText = `${linkCss};padding:${compact ? '26px 6px 2px' : '14px 6px'};margin:0 -6px;white-space:nowrap`;
      sentence.appendChild(a);
    }
    // Customize stands beside the two buttons, at their height: inside the sentence it was a 31px target.
    const custom = doc.createElement('button');
    custom.type = 'button';
    custom.textContent = t.customize;
    custom.style.cssText = `${linkCss};flex:none;min-height:44px;padding:0 6px`;
    const row = doc.createElement('div');
    row.style.cssText = compact
      ? 'display:flex;gap:8px;flex:1 1 0'
      : 'display:flex;gap:8px;flex:0 0 auto';
    // The bar is fixed over the page, so page chrome that reaches the bottom of the screen (the
    // phone menu panel) has to stop above it. Publish the bar's height on the root element as
    // `--ebda-consent-h` (px) while it is shown, and take it away with the bar. The name and the
    // unit are read by the sites' stylesheets: change them together.
    const root = doc.documentElement;
    const publishHeight = () => {
      const h = Math.ceil(bar.getBoundingClientRect().height);
      root.style.setProperty('--ebda-consent-h', `${h}px`);
    };
    // Keeps the value true when the bar wraps differently (rotation, a font arriving late).
    const Observer = (win as Window & { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
    const sizeWatch = typeof Observer === 'function' ? new Observer(publishHeight) : null;
    const answer = (analytics: boolean, marketing: boolean) => {
      setConsent({ analytics, marketing });
      bar.remove();
      sizeWatch?.disconnect();
      root.style.removeProperty('--ebda-consent-h');
    };
    // Reject and Accept are the SAME control: same size, same fill, one tap each.
    const btnCss = `min-height:44px;padding:0 ${compact ? 10 : 16}px;border-radius:12px;font:inherit;font-weight:500;white-space:nowrap;cursor:pointer;${compact ? 'flex:1;' : ''}background:transparent;color:#F3F1EC;border:1px solid #A9A49B`;
    const mk = (label: string, choice: boolean) => {
      const b = doc.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.style.cssText = btnCss;
      b.addEventListener('click', () => answer(choice, choice));
      return b;
    };
    row.append(mk(t.reject, false), mk(t.accept, true));
    // Customize swaps the two buttons for one choice per purpose and a save button.
    custom.addEventListener('click', () => {
      const box = (label: string) => {
        const l = doc.createElement('label');
        l.style.cssText = 'display:flex;align-items:center;gap:8px;min-height:44px;flex:1 0 auto';
        const i = doc.createElement('input');
        i.type = 'checkbox';
        i.style.cssText = 'width:20px;height:20px;accent-color:' + BRAND.colors.gold;
        l.append(i, label);
        return { l, i };
      };
      const an = box(t.analytics);
      const mkt = box(t.marketing);
      const save = doc.createElement('button');
      save.type = 'button';
      save.textContent = t.save;
      save.style.cssText = btnCss + ';flex:1 0 auto';
      save.addEventListener('click', () => answer(an.i.checked, mkt.i.checked));
      row.style.flexWrap = 'wrap';
      row.replaceChildren(an.l, mkt.l, save);
      custom.remove();
    });
    // The notice mounts late and can appear under a tap that was meant for the page (row 3716, same as the shop's notice):
    // for half a second a clear cover takes the pointers. Keyboard and screen readers are not held back.
    const cover = doc.createElement('div');
    cover.setAttribute('aria-hidden', 'true');
    cover.dataset.ebdaConsentCover = '';
    cover.style.cssText = 'position:absolute;inset:0;z-index:1';
    win.setTimeout(() => cover.remove(), 500);
    bar.append(p, row, custom, cover);
    doc.body.appendChild(bar);
    publishHeight();
    sizeWatch?.observe(bar);
  }

  function signupPayload(): SignupTracking | undefined {
    const c = readConsent();
    if (!c || !hasAnyConsent(c)) return undefined;
    const attribution = parseAttribution(readCookie(doc, EBDA_ATTRIBUTION_COOKIE)) ?? undefined;
    const fbp = readCookie(doc, META_FBP_COOKIE) ?? undefined;
    const fbc = readCookie(doc, META_FBC_COOKIE) ?? attribution?.fbc;
    let phId: string | undefined;
    try {
      phId = phInstance?.get_distinct_id?.() || undefined;
    } catch {
      phId = undefined;
    }
    return {
      ...(attribution ? { attribution } : {}),
      ...(fbp ? { fbp } : {}),
      ...(fbc ? { fbc } : {}),
      ...(phId ? { phId } : {}),
      consent: { analytics: c.analytics, marketing: c.marketing },
    };
  }

  return {
    consent: readConsent,
    start,
    setConsent,
    track,
    pageView: () => track('page_view'),
    signupPayload,
    showBanner,
  };
}
