import type { OgLine } from './og-arabic';

/**
 * The fonts for a name in Arabic, read by us. Left to the renderer, a font that cannot be read is swallowed:
 * the name is drawn as empty boxes on a card that looks fine to the server (and the miss is remembered for
 * the life of the isolate). Here a miss is `null`, and the card goes out without the name instead.
 *
 * Same source and families the renderer used (Google Fonts, OFL), asking only for the name's own characters.
 */
export interface OgFont {
  name: string;
  data: ArrayBuffer;
  weight: 400;
  style: 'normal';
}

const TIMEOUT_MS = 3_000;
/** Without a browser this old the service answers with a format the renderer cannot read. */
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; U; Intel Mac OS X 10_6_8; de-at) AppleWebKit/533.21.1 (KHTML, like Gecko) Version/5.0.5 Safari/533.21.1';
const ARABIC = /[\u0660-\u0669\u06F0-\u06F9\uFB50-\uFDFF\uFE70-\uFEFF]/;

async function readFont(family: string, text: string, signal: AbortSignal): Promise<OgFont | null> {
  const css = await fetch(
    `https://fonts.googleapis.com/css2?family=${family.replace(/ /g, '+')}&text=${encodeURIComponent(text)}`,
    { headers: { 'User-Agent': USER_AGENT }, next: { revalidate: 86_400 }, signal }
  );
  if (!css.ok) return null;
  const url = (await css.text()).match(
    /src: url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\) format\('(?:opentype|truetype)'\)/
  )?.[1];
  if (!url) return null;
  const file = await fetch(url, { next: { revalidate: 86_400 }, signal });
  if (!file.ok) return null;
  return { name: family, data: await file.arrayBuffer(), weight: 400, style: 'normal' };
}

/** `[]`: the renderer's own font is enough. `null`: a font is needed and could not be read. */
export async function loadOgFonts(line: OgLine): Promise<OgFont[] | null> {
  const characters = [...new Set(line.words.join(' '))];
  if (!characters.some(c => ARABIC.test(c))) return [];
  const arabic = characters.filter(c => ARABIC.test(c) || c === ' ').join('');
  const rest = characters.filter(c => !ARABIC.test(c) && c !== ' ').join('');
  try {
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    // Handing the renderer any font takes its built-in one away, so Latin and digits need theirs too.
    const fonts = await Promise.all([
      ...(rest ? [readFont('Geist', `${rest} `, signal)] : []),
      readFont('Noto Sans Arabic', arabic, signal),
    ]);
    return fonts.every(f => f !== null) ? fonts : null;
  } catch {
    return null;
  }
}
