// The 404 of the BUILT site, as the Worker serves it: starts the real wrangler.jsonc on workerd over out/ and reads the raw HTML
// (no browser script runs). Part of `npm run build`, so CI and the deploy both stop when a missing /en/ address answers in Arabic.
import { fileURLToPath } from 'node:url';
import { unstable_startWorker } from 'wrangler';

const CASES = [
  ['/nope/', 'ar'],
  ['/a/b/', 'ar'],
  ['/en/nope/', 'en'],
  ['/en/a/b/', 'en'],
  ['/en/for/nope/', 'en'],
];
const WANT = {
  ar: { html: 'lang="ar" dir="rtl"', title: 'الصفحة مش موجودة', cta: 'افتح متجرك', login: 'دخول' },
  en: { html: 'lang="en" dir="ltr"', title: 'Page not found', cta: 'Open your store', login: 'Log in' },
};

const worker = await unstable_startWorker({
  config: fileURLToPath(new URL('../wrangler.jsonc', import.meta.url)),
  dev: { server: { port: 0 }, inspector: false, logLevel: 'error' },
});
const bad = [];
try {
  for (const [path, lang] of CASES) {
    const res = await worker.fetch(`http://localhost${path}`);
    const html = await res.text();
    const w = WANT[lang];
    const header = html.match(/<header[\s\S]*?<\/header>/)?.[0] ?? '';
    const checks = {
      status: res.status === 404,
      html: (html.match(/<html[^>]*>/)?.[0] ?? '').includes(w.html),
      title: (html.match(/<title>([^<]*)/)?.[1] ?? '').startsWith(w.title),
      cta: header.includes(w.cta),
      login: header.includes(w.login),
      otherLanguage: !header.includes(WANT[lang === 'ar' ? 'en' : 'ar'].cta),
      noindex: /<meta name="robots" content="noindex/.test(html),
    };
    for (const [name, ok] of Object.entries(checks)) if (!ok) bad.push(`${path}: ${name}`);
  }
} finally {
  await worker.dispose();
}
if (bad.length) {
  console.error(`404 check failed:\n  ${bad.join('\n  ')}`);
  process.exit(1);
}
console.log(`404 check: ${CASES.length} addresses answer in their own language`);
process.exit(0);
