/**
 * Store-aware Open Graph card generator (1200×630) — `GET /og?slug=<slug>`.
 *
 * Replaces the old file-convention `app/opengraph-image.tsx`. That special file
 * was served at a fixed `/opengraph-image` URL with NO way to carry the store
 * identity, so for path-based storefronts (`<slug>.ebda.app`)
 * WhatsApp fetched `…/opengraph-image` with no `/<slug>` context and the route
 * resolved to the PLATFORM-DEFAULT store — every path-based store's link
 * preview showed the generic "Force" card instead of the merchant's branding.
 *
 * This route takes the store identity explicitly via `?slug=`, so the card
 * always renders the correct store. When no slug is supplied (custom-domain
 * stores resolve by Host header) it falls back to the request-context store.
 *
 * Design (unchanged from the previous card):
 *   - Background: store's primary brand color (theme.primaryColor HSL or Ebda night)
 *   - Centered: store logo (store.ogImage / store.logo) up to 420×220, PNG, JPEG,
 *     GIF or SVG-rasterized-via-sharp; falls back to the store name in large text
 *   - Store name badge at the bottom
 *
 * Arabic names are joined and ordered by `lib/og-arabic` before the renderer sees them.
 *
 * Always 200 with an image: a logo that cannot be read, a script that cannot be drawn or a renderer error costs the
 * card that one part (see `GET`), and the failure is logged.
 *
 * Not kept: every read is checked again (`max-age=0`); WhatsApp and Facebook keep their own copy. Store data
 * is fetched with a short revalidate so a logo/name change reflects within ~a minute. After a logo change,
 * force a fresh scrape via the Facebook Sharing Debugger.
 */

import { ImageResponse } from 'next/og';
import type { ReactElement } from 'react';
import { ogLine, type OgLine } from '../../lib/og-arabic';
import { loadOgFonts, type OgFont } from '../../lib/og-fonts';
import { loadOgLogo } from '../../lib/og-logo';
import {
  getStore,
  resolveStoreBySlug,
  StoreTemporarilyUnavailableError,
  type ResolvedStore,
} from '../../lib/store-resolver';

/** Longest one attempt at drawing may take: the renderer reads fonts over the network with no limit of its own. */
const RENDER_DEADLINE_MS = 5_000;
/** Longest the whole answer may take; past it the built-in picture goes out. */
const ANSWER_DEADLINE_MS = 8_000;

/** 600x315 plain dark PNG: the answer when nothing at all can be drawn. */
const STAND_IN_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAlgAAAE7CAIAAACOjGjiAAAD0ElEQVR42u3VsQ0AAAjDsK7A//9ySC35gizJ7AFArUgAgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECgBECYIQqAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEAGCEABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghAEaoAgBGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCABGCIARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAoARAmCEEgBghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghABghAAYoQoAGCEAGCEAGCEAFHnlPIl7n3ykDAAAAABJRU5ErkJggg==';

// node runtime (NOT edge): on Vercel/Node we rasterize SVG store logos to PNG
// (via a runtime-gated dynamic `sharp` import) so the card can <img> them —
// Satori (the ImageResponse renderer) cannot render an SVG <img> source, which
// is why an SVG logo previously showed the store name instead of the logo.
//
// Cloudflare/Workers note: `sharp` is a native module that cannot run on
// Workers. The import is dynamic + gated on isCloudflareRuntime() — the
// OpenNext build marks `sharp` external, and SVG logos gracefully fall back to
// the branded name card there. Raster logos + the name-card path render
// identically on both. No Vercel regression.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SIZE = { width: 1200, height: 630 };

/** True under Cloudflare (OpenNext) rather than Vercel/Node. */
function isCloudflareRuntime(): boolean {
  return !!process.env.OPEN_NEXT_CLOUDFLARE || !!process.env.CF_PAGES;
}

/** Rasterize an SVG buffer to a PNG data URI via sharp on Node. Returns null on
 *  Cloudflare (sharp is native → Workers-incompatible) or any failure, so the
 *  caller falls back to the branded name card. */
async function rasterizeSvgToPng(svgBuf: Uint8Array): Promise<string | null> {
  if (isCloudflareRuntime()) return null;
  try {
    // Non-literal specifier: the Cloudflare bundler can't statically resolve a
    // computed import, so it leaves `sharp` as a runtime require rather than
    // bundling the native binary. Unreachable on Workers (guard above).
    const sharpModule = ['sh', 'arp'].join('');
    const sharp = (await import(/* webpackIgnore: true */ sharpModule)).default;
    const png = await sharp(svgBuf, { density: 240 })
      .resize(600, 600, { fit: 'inside', withoutEnlargement: false })
      .png()
      .toBuffer();
    return `data:image/png;base64,${png.toString('base64')}`;
  } catch {
    return null;
  }
}

/** "H S% L%" → "hsl(H, S%, L%)"; pass-through for "#hex"; Ebda night fallback (D1016-ORANGE-1). */
function hslComponentsToCss(hslComponents: string | undefined): string {
  if (!hslComponents) return 'hsl(210, 9%, 4%)';
  if (hslComponents.startsWith('#')) return hslComponents;
  const match = hslComponents.match(/^([\d.]+)\s+([\d.]+%)\s+([\d.]+%)/);
  if (match) return `hsl(${match[1]}, ${match[2]}, ${match[3]})`;
  return 'hsl(210, 9%, 4%)';
}

/** Lighten an HSL component string toward white for the background gradient. */
function lightenHsl(hslComponents: string | undefined, lightenBy = 15): string {
  if (!hslComponents || hslComponents.startsWith('#')) return 'hsl(210, 9%, 19%)';
  const match = hslComponents.match(/^([\d.]+)\s+([\d.]+)%\s+([\d.]+)%/);
  if (!match) return 'hsl(210, 9%, 19%)';
  const h = match[1];
  const s = match[2];
  const l = Math.min(95, parseFloat(match[3]) + lightenBy);
  return `hsl(${h}, ${s}%, ${l}%)`;
}

/** Draws to bytes here, inside the caller's `try`: `ImageResponse` alone fails later, after the 200 is sent. */
async function draw(card: ReactElement, fonts: OgFont[]): Promise<Response> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      (async () => {
        const image = new ImageResponse(card, { ...SIZE, ...(fonts.length ? { fonts } : {}) });
        const bytes = await image.arrayBuffer();
        if (!bytes.byteLength) throw new Error('empty image');
        return new Response(bytes, { headers: image.headers });
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('drawing took too long')), RENDER_DEADLINE_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * `resolveStoreBySlug` now THROWS on a transient resolve failure (429/5xx/
 * network) so storefront pages can show retry copy instead of a false 404.
 * This route's contract is the opposite — "so the route never throws" below —
 * because a social card must degrade to the branded default rather than take
 * the request down. So the transient is swallowed here and the caller falls
 * back to the header-resolved / platform-default store.
 */
async function resolveCardStoreBySlug(slug: string): Promise<ResolvedStore | null | 'unavailable'> {
  try {
    return await resolveStoreBySlug(slug);
  } catch (error) {
    if (error instanceof StoreTemporarilyUnavailableError) return 'unavailable';
    throw error;
  }
}

/** A name as the renderer can draw it. Right to left it is laid out word by word, so a long one wraps in reading order. */
function words({ rtl, words }: OgLine, fill = false): ReactElement | string {
  if (words.length === 1) return words[0]!;
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: rtl ? 'row-reverse' : 'row',
        flexWrap: 'wrap',
        justifyContent: 'center',
        alignItems: 'center',
        width: fill ? '100%' : 'auto',
        columnGap: '0.28em',
      }}
    >
      {words.map((word, i) => (
        <div key={i} style={{ display: 'flex' }}>
          {word}
        </div>
      ))}
    </div>
  );
}

/** The card with whatever can be drawn: a logo, a name, both, or the store's colours alone. */
function card(theme: string | undefined, logo: string | null, name: OgLine | null): ReactElement {
  const bgColor = hslComponentsToCss(theme);
  const bgLight = lightenHsl(theme, 20);
  return (
    <div
      style={{
        display: 'flex',
        width: '1200px',
        height: '630px',
        background: `linear-gradient(135deg, ${bgColor} 0%, ${bgLight} 100%)`,
        alignItems: 'center',
        justifyContent: 'center',
        flexDirection: 'column',
        position: 'relative',
        fontFamily: 'sans-serif',
      }}
    >
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background: 'rgba(0,0,0,0.08)',
          backgroundImage:
            'radial-gradient(circle at 20% 20%, rgba(255,255,255,0.12) 0%, transparent 50%)',
        }}
      />

      {logo ? (
        <img
          src={logo}
          alt=""
          style={{
            maxWidth: '420px',
            maxHeight: '220px',
            objectFit: 'contain',
            borderRadius: '16px',
            backgroundColor: 'rgba(255,255,255,0.95)',
            padding: '24px 32px',
            boxShadow: '0 8px 40px rgba(0,0,0,0.18)',
          }}
        />
      ) : name ? (
        <div
          style={{
            display: 'flex',
            color: '#ffffff',
            // A long name takes smaller letters, so that it stays clear of the badge below.
            fontSize: name.words.length > 5 ? '60px' : '80px',
            fontWeight: 700,
            textShadow: '0 4px 16px rgba(0,0,0,0.3)',
            textAlign: 'center',
            padding: '0 60px',
            maxWidth: '1000px',
            // Words laid out one by one need a set width to wrap inside.
            ...(name.words.length > 1 ? { width: '1000px' } : {}),
            wordBreak: 'break-word',
          }}
        >
          {words(name, true)}
        </div>
      ) : null}

      {name ? (
        <div
          style={{
            position: 'absolute',
            bottom: '40px',
            display: 'flex',
            alignItems: 'center',
            backgroundColor: 'rgba(0,0,0,0.35)',
            color: '#ffffff',
            fontSize: '28px',
            fontWeight: 600,
            padding: '12px 32px',
            borderRadius: '999px',
            backdropFilter: 'blur(8px)',
          }}
        >
          {words(name)}
        </div>
      ) : null}
    </div>
  );
}

function standIn(): Response {
  return new Response(Buffer.from(STAND_IN_PNG, 'base64'), {
    headers: { 'content-type': 'image/png', 'cache-control': 'no-store' },
  });
}

export async function GET(request: Request): Promise<Response> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<Response>(resolve => {
    timer = setTimeout(() => {
      // eslint-disable-next-line no-console -- the failure record (the card still answers 200)
      console.error('[og] no card in time');
      resolve(standIn());
    }, ANSWER_DEADLINE_MS);
  });
  try {
    return await Promise.race([answer(request), late]);
  } finally {
    clearTimeout(timer);
  }
}

async function answer(request: Request): Promise<Response> {
  // Something failed that may work next time. A lasting gap (a WebP logo) keeps `ImageResponse`'s own header,
  // the same as a whole card: it asks for a fresh read every time.
  let passing = false;
  let theme: string | undefined;
  let name: OgLine | null = null;
  let logo: string | null = null;
  let fonts: OgFont[] = [];
  try {
    const slug = new URL(request.url).searchParams.get('slug');
    // Slug wins (path-based stores); fall back to header-resolved store (custom domains) or the platform
    // default. Never the demo `?look=` preview: the card is stored publicly, so a previewed colour must
    // not reach it.
    const bySlug = slug ? await resolveCardStoreBySlug(slug) : null;
    passing = bySlug === 'unavailable';
    const store =
      bySlug && bySlug !== 'unavailable' ? bySlug : await getStore({ demoPreview: false });
    theme = (store.theme as unknown as Record<string, unknown>)?.primaryColor as string | undefined;
    const storeName = store.name || 'Store';
    name = ogLine(storeName);
    if (name) {
      const read = await loadOgFonts(name);
      if (read) fonts = read;
      else {
        name = null;
        passing = true;
        // eslint-disable-next-line no-console -- the failure record (the card still answers 200)
        console.error('[og] name left out: font not read');
      }
    }
    const found = await loadOgLogo([store.ogImage, store.logo], rasterizeSvgToPng);
    logo = found.src;
    passing ||= found.problem === 'passing';
  } catch (error) {
    passing = true;
    // eslint-disable-next-line no-console -- the failure record (the card still answers 200)
    console.error(`[og] store not read: ${error instanceof Error ? error.name : 'unknown'}`);
  }

  // Each attempt drops what may have broken the one before it.
  const attempts: [string | null, OgLine | null][] = [[logo, name]];
  if (logo) attempts.push([logo, null], [null, name]);
  if (name || logo) attempts.push([null, null]);

  for (const [i, [src, text]] of attempts.entries()) {
    try {
      const response = await draw(card(theme, src, text), text ? fonts : []);
      // After a passing failure the card is not kept: the next read may get the whole one.
      if (passing || i > 0) response.headers.set('cache-control', 'no-store');
      return response;
    } catch (error) {
      // eslint-disable-next-line no-console -- the failure record (the card still answers 200)
      console.error(
        `[og] card not drawn (attempt ${i + 1}): ${error instanceof Error ? error.message.slice(0, 200) : 'unknown'}`
      );
    }
  }
  return standIn();
}
