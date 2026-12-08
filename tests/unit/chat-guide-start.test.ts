/**
 * While a new merchant cannot connect a WhatsApp number alone (CHAT_SELF_START is false), every Ebda Chat guide and the docs page
 * "connect your number" say on top how to start: message us. The line is gone when the setting is true. The guides themselves are
 * pinned copies, so the line is drawn by the site builders; the tests read the built pages.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CHAT_SELF_START, chatGuideStart, chatStart, whatsappUrl } from '@ebda/shared/brand';
// @ts-expect-error plain .mjs build helper
import { renderChatGuideStart } from '../../packages/site-kit/src/build/shell.mjs';
// @ts-expect-error plain .mjs build helper
import { buildAssets } from '../../apps/api/scripts/build-help-corpus.mjs';

const REPO = join(__dirname, '..', '..');
const MARK = 'guide-start';

describe('the line itself', () => {
  for (const lang of ['ar', 'en'] as const) {
    it(`${lang}: off = text, the Chat page's button words and a message that names the guide; on = nothing`, () => {
      const off = chatGuideStart(lang, 'Guide & title', false)!;
      expect(off.label).toBe(chatStart(lang, undefined, false).label);
      expect(off.href.startsWith(`${whatsappUrl()}?text=`)).toBe(true);
      expect(decodeURIComponent(off.href)).toContain('Guide & title');
      // no promised time
      expect(off.text).not.toMatch(/\d|minute|hour|day|دقيق|ساع|يوم/);
      expect(renderChatGuideStart(lang, 'T', false)).toContain(MARK);

      expect(chatGuideStart(lang, 'T', true)).toBeNull();
      expect(renderChatGuideStart(lang, 'T', true)).toBe('');
    });
  }
});

describe('the built pages', () => {
  let tmp = '';
  const read = (...p: string[]) => readFileSync(join(tmp, ...p), 'utf8');
  const run = (app: string, env: Record<string, string>) =>
    execFileSync('npx', ['tsx', join(REPO, 'apps', app, 'scripts/build.mjs')], {
      cwd: join(REPO, 'apps', app),
      env: { ...process.env, ...env },
      stdio: 'pipe',
    });
  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), 'chat-guide-start-'));
    mkdirSync(join(tmp, 'gen'));
    writeFileSync(join(tmp, 'gen/openapi.json'), JSON.stringify({ openapi: '3.0.0', paths: {} }));
    writeFileSync(join(tmp, 'gen/coverage.json'), JSON.stringify({ operations: 0, handlers: 0 }));
    run('help', { HELP_OUT_DIR: join(tmp, 'help') });
    run('docs', { DOCS_OUT_DIR: join(tmp, 'docs'), DOCS_GENERATED_DIR: join(tmp, 'gen') });
  }, 180_000);
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  const has = (html: string) => html.includes(`class="callout ${MARK}"`);

  for (const [lang, prefix] of [
    ['ar', ''],
    ['en', 'en'],
  ] as const) {
    it(`help, ${lang}: every Chat guide has the line exactly when the setting is off, a Store guide never`, () => {
      const guides = readdirSync(join(REPO, 'apps/help/content', lang, 'whatsapp'));
      expect(guides.length).toBeGreaterThan(20);
      for (const g of guides) {
        const slug = g.replace(/\.mdx$/, '');
        expect([slug, has(read('help', prefix, 'whatsapp', slug, 'index.html'))]).toEqual([
          slug,
          !CHAT_SELF_START,
        ]);
      }
      expect(has(read('help', prefix, 'account-security', 'index.html'))).toBe(false);
    });
  }

  for (const [lang, prefix] of [
    ['en', ''],
    ['ar', 'ar'],
  ] as const) {
    it(`docs, ${lang}: only "connect your number" has the line`, () => {
      expect(has(read('docs', prefix, 'whatsapp/connect-your-number/index.html'))).toBe(
        !CHAT_SELF_START
      );
      expect(has(read('docs', prefix, 'whatsapp/webhooks/index.html'))).toBe(false);
    });
  }
});

describe('the assistant', () => {
  it('the part with the steps of the connect guide says how to start, in both languages', async () => {
    const { corpus } = (await buildAssets()) as { corpus: string };
    for (const [lang, head] of [
      ['ar', '## الخطوات'],
      ['en', '## Steps'],
    ] as const) {
      const text = chatGuideStart(lang, '', false)!.text;
      const line = corpus
        .split('\n')
        .find(
          l =>
            l.includes('"articleId":"whatsapp/connect-your-own-number"') &&
            l.includes(`"locale":"${lang}"`)
        )!;
      const doc = JSON.parse(line.replace(/,$/, '')) as { chunks: string[] };
      const steps = doc.chunks.filter(c => c.startsWith(head));
      expect(steps).toHaveLength(1);
      expect(steps[0]!.includes(text)).toBe(!CHAT_SELF_START);
    }
  }, 60_000);
});
