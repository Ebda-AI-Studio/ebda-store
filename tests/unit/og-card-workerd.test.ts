/**
 * `GET /og` always answers 200 with an image (one shop's card answered 500 with an empty body).
 *
 * The real route and the real renderer (the Workers build of @vercel/og) run on workerd via miniflare; only
 * the store lookup is a stub. Every outbound request is served here, so nothing touches the network.
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { Miniflare, Response as MiniResponse, convertV4MiniflareOptions } from 'miniflare';

const ROOT = path.resolve(__dirname, '../..');
const OG = path.dirname(createRequire(import.meta.url).resolve('next/package.json'));
const OG_DIR = path.join(OG, 'dist/compiled/@vercel/og');
const MEDIA = 'https://media.ebda.app';
/** What `ImageResponse` itself answers with, and so what a whole card carries. */
const KEPT = 'public, max-age=0, must-revalidate';

/** A valid RGB PNG; `noise` keeps it from compressing, so the file is as big as the picture. */
function png(width: number, height: number, noise = false): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([head, body, sum]);
  };
  const raw = Buffer.alloc((1 + width * 3) * height, 120);
  let seed = 1;
  for (let y = 0; y < height; y++) {
    raw[y * (1 + width * 3)] = 0;
    if (!noise) continue;
    for (let x = 1; x <= width * 3; x++) {
      seed = (seed * 48271) % 2147483647;
      raw[y * (1 + width * 3) + x] = seed & 255;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const FILES: Record<string, Buffer> = {
  '/ok.png': png(200, 100),
  '/large.png': png(900, 700, true), // about 1.9 MB
  '/huge-file.png': png(1600, 1100, true), // over the 4 MB cap
  '/huge-picture.png': png(4000, 3000),
  '/broken.png': Buffer.from('<html>not an image at all, only its name says so</html>'),
  '/cut.png': png(200, 100).subarray(0, 40),
  '/modern.avif': Buffer.from('\0\0\0 ftypavif\0\0\0\0avifmif1miaf'),
  '/modern.webp': Buffer.from('RIFF\x1a\0\0\0WEBPVP8 \x0e\x00\x00\x000000000000'),
};

/** Names that made the renderer throw, then ordinary ones: none of them may cost the card its 200. */
const ARABIC_NAMES = [
  'القاضى',
  'لأدوات',
  'الأسماك',
  'أدوات',
  'محل الله',
  'بيت العطور',
  'مكتبة النور',
  'متجر أميرة',
  'صيد',
  'عالم الهدايا',
  'Nile مكتبة 2024',
];

/** Google Fonts as the route sees it, served from disk: a real Arabic font (OFL) and Geist. */
const FONTS: Record<string, string> = {
  '/geist.ttf': path.join(OG_DIR, 'Geist-Regular.ttf'),
  '/arabic.ttf': path.join(ROOT, 'tests/fixtures/og/NotoSansArabic-subset.ttf'),
};
let fontsDown = false;

let mf: Miniflare;
const logs: string[] = [];

beforeAll(async () => {
  const bundle = await build({
    stdin: {
      contents: `import { GET } from './apps/web/src/app/og/route';
export default { fetch: request => {
  globalThis.__store = JSON.parse(decodeURIComponent(request.headers.get('x-store')));
  return GET(request);
} };`,
      resolveDir: ROOT,
      loader: 'ts',
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    conditions: ['workerd', 'worker', 'browser'],
    jsx: 'automatic',
    define: {
      'import.meta.url': '"https://assets.test/og.js"',
      'process.env.NEXT_PUBLIC_MEDIA_ORIGIN': `"${MEDIA}"`,
      'process.env.STORAGE_PUBLIC_URL': 'undefined',
      'process.env.OPEN_NEXT_CLOUDFLARE': '"1"',
      'process.env.CF_PAGES': 'undefined',
      // Next's own `next/og` wrapper (it sets the headers) picks the Workers build by these.
      'process.env.NEXT_RUNTIME': '"edge"',
      'process.env.NODE_ENV': '"production"',
      'process.env.__NEXT_CACHE_COMPONENTS': 'undefined',
    },
    external: ['*.wasm?module', './geist.ttf', 'node:*'],
    plugins: [
      {
        name: 'stubs',
        setup(b) {
          // workerd allows no fetch at start-up: the bundled font goes in as a module, as OpenNext does.
          b.onLoad({ filter: /index\.edge\.js$/ }, () => ({
            contents: readFileSync(path.join(OG_DIR, 'index.edge.js'), 'utf8').replace(
              /var fallbackFont = fetch\([\s\S]*?res\.arrayBuffer\(\)\);/,
              'import __geist from "./geist.ttf";\nvar fallbackFont = Promise.resolve(__geist);'
            ),
          }));
          b.onResolve({ filter: /^next\/og$/ }, () => ({
            path: path.join(OG, 'dist/server/og/image-response.js'),
          }));
          // The wrapper also names the Node build, which never runs here.
          b.onResolve({ filter: /index\.node\.js$/ }, () => ({ path: 'none', namespace: 'none' }));
          b.onLoad({ filter: /.*/, namespace: 'none' }, () => ({ contents: '' }));
          b.onResolve({ filter: /lib\/store-resolver$/ }, () => ({
            path: 'store',
            namespace: 'stub',
          }));
          b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            contents: `export class StoreTemporarilyUnavailableError extends Error {}
export async function resolveStoreBySlug() {
  if (globalThis.__store.delay) await new Promise(done => setTimeout(done, globalThis.__store.delay));
  if (globalThis.__store.fail) throw new Error('boom');
  return globalThis.__store;
}
export const getStore = resolveStoreBySlug;`,
          }));
        },
      },
    ],
  });
  const script = bundle.outputFiles[0].text.replace(/"\.\/(\w+)\.wasm\?module"/g, '"./$1.wasm"');
  mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: 'og',
          compatibilityDate: '2025-08-16',
          compatibilityFlags: ['nodejs_compat'],
          modules: [
            { type: 'ESModule', path: 'index.mjs', contents: script },
            {
              type: 'Data' as const,
              path: 'geist.ttf',
              contents: readFileSync(path.join(OG_DIR, 'Geist-Regular.ttf')),
            },
            ...['yoga', 'resvg'].map(n => ({
              type: 'CompiledWasm' as const,
              path: `${n}.wasm`,
              contents: readFileSync(path.join(OG_DIR, `${n}.wasm`)),
            })),
          ],
          async outboundService(request) {
            const url = new URL(request.url);
            if (url.hostname.startsWith('fonts.')) {
              if (fontsDown) return new MiniResponse('down', { status: 503 });
              if (url.hostname === 'fonts.gstatic.com') {
                return new MiniResponse(readFileSync(FONTS[url.pathname]!));
              }
              const file = url.searchParams.get('family') === 'Geist' ? 'geist' : 'arabic';
              return new MiniResponse(
                `@font-face { src: url(https://fonts.gstatic.com/${file}.ttf) format('truetype'); }`
              );
            }
            if (url.pathname === '/slow.png') {
              await new Promise(done => setTimeout(done, 6_000));
            }
            const file = url.origin === MEDIA ? FILES[url.pathname] : undefined;
            return file ? new MiniResponse(file) : new MiniResponse('no', { status: 404 });
          },
        },
      ],
      handleStructuredLogs: ({ message }: { message: string }) => logs.push(message),
    })
  );
}, 60_000);

afterAll(() => mf?.dispose());

async function card(store: Record<string, unknown>) {
  logs.length = 0;
  const res = await mf.dispatchFetch('http://shop.test/og?slug=shop', {
    headers: { 'x-store': encodeURIComponent(JSON.stringify(store)) },
  });
  const body = Buffer.from(await res.arrayBuffer());
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('image/png');
  expect(body.subarray(0, 8)).toEqual(FILES['/ok.png'].subarray(0, 8));
  // Logs arrive on their own channel, a moment after the answer.
  await new Promise(done => setTimeout(done, 100));
  return { body, cache: res.headers.get('cache-control') };
}

const shop = (logo?: string, name = 'Shop') => ({ name, logo: logo && MEDIA + logo, theme: {} });

describe('the /og card on workerd', { timeout: 60_000 }, () => {
  it('draws a logo, a large one too', async () => {
    const plain = await card(shop());
    for (const file of ['/ok.png', '/large.png']) {
      const drawn = await card(shop(file));
      expect(drawn.body.equals(plain.body), file).toBe(false);
      expect(drawn.cache).toBe(KEPT);
    }
  });

  it.each([
    ['/huge-file.png', KEPT],
    ['/huge-picture.png', KEPT],
    ['/broken.png', KEPT],
    ['/cut.png', KEPT],
    ['/modern.avif', KEPT],
    ['/modern.webp', KEPT],
    ['/missing.png', 'no-store'],
    ['/slow.png', 'no-store'],
  ])('leaves %s out, draws the name, logs it (%s)', async (file, cache) => {
    const plain = await card(shop());
    const drawn = await card(shop(file));
    expect(drawn.body.equals(plain.body)).toBe(true);
    expect(drawn.cache).toBe(cache);
    expect(logs.join('\n')).toContain('[og] logo left out');
  });

  it('does not keep a card drawn with the second-choice logo after a passing failure', async () => {
    const whole = await card(shop('/ok.png'));
    const drawn = await card({ ...shop('/ok.png'), ogImage: MEDIA + '/missing.png' });
    expect(drawn.body.equals(whole.body)).toBe(true);
    expect(drawn.cache).toBe('no-store');
  });

  it('answers with the built-in picture when there is no card in time', async () => {
    const answer = await card({ ...shop(), delay: 12_000 });
    expect(answer.cache).toBe('no-store');
    expect(logs.join('\n')).toContain('[og] no card in time');
  });

  it('draws Arabic and mixed names', async () => {
    const unnamed = await card(shop(undefined, 'שלום'));
    for (const name of ARABIC_NAMES) {
      const drawn = await card(shop(undefined, name));
      expect(drawn.body.equals(unnamed.body), name).toBe(false);
      expect(logs.join('\n'), name).not.toContain('[og] card not drawn');
      // The renderer never had to look for a font of its own: every letter had one.
      expect(logs.join('\n'), name).not.toContain('Failed to load');
    }
  });

  it('leaves the name off, and does not keep the card, when the font cannot be read', async () => {
    const unnamed = await card(shop(undefined, 'שלום'));
    fontsDown = true;
    try {
      for (const name of ['محل الله', 'Nile مكتبة 2024']) {
        const drawn = await card(shop(undefined, name));
        expect(drawn.body.equals(unnamed.body), name).toBe(true);
        expect(drawn.cache).toBe('no-store');
        expect(logs.join('\n')).toContain('[og] name left out: font not read');
      }
    } finally {
      fontsDown = false;
    }
  });

  it('leaves off a name in a script it cannot draw, with the header of a whole card', async () => {
    const drawn = await card(shop(undefined, 'שלום'));
    expect(drawn.cache).toBe(KEPT);
  });

  it('answers with an image when the store cannot be read', async () => {
    const answer = await card({ fail: true });
    expect(answer.cache).toBe('no-store');
    expect(logs.join('\n')).toContain('[og] store not read');
  });
});
