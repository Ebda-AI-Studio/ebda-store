import logger from './logger';

type Subsets = { range: string; hex: string }[];
let css: string | undefined;

/**
 * The @font-face rules of the Arabic invoice, with our own font files inside (data: URLs): the document is shown as srcDoc and
 * as a blob: page, where a relative URL has no host, and nothing may be asked from Google. The files are their own Worker
 * module (cf/modules/invoice-font.mjs, scripts/ci/gen-invoice-font-module.mjs), loaded on the first Arabic invoice and kept per
 * isolate. A module that does not load never costs the invoice: it prints in the system's Arabic font, and the log says so.
 */
export async function invoiceFontCss(): Promise<string> {
  try {
    // The finished text is kept, never the promise: on a Worker a request must not wait for a promise of another request.
    return (css ??= await load());
  } catch (err) {
    logger.error({ err }, 'invoice font module failed to load');
    return '';
  }
}

async function load(): Promise<string> {
  // Variable specifiers are left alone by the bundler (same pattern as lib/barcode-png/render.ts): './cf/...' inside the
  // deployed worker.js, '../cf/...' next to the sources.
  let first: unknown;
  for (const spec of ['./cf/modules/invoice-font.mjs', '../cf/modules/invoice-font.mjs']) {
    try {
      return toCss(((await import(/* @vite-ignore */ spec)) as { default: Subsets }).default);
    } catch (err) {
      first ??= err;
    }
  }
  throw first;
}

const toCss = (subsets: Subsets): string =>
  subsets
    .map(({ range, hex }) => {
      const data = Buffer.from(hex, 'hex').toString('base64');
      return (
        `@font-face { font-family: 'Noto Sans Arabic'; font-style: normal; font-weight: 100 900; font-display: swap; ` +
        `src: url(data:font/woff2;base64,${data}) format('woff2'); unicode-range: ${range}; }`
      );
    })
    .join('\n    ');
