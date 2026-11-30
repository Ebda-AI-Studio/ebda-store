// Link audit for the built site (`npm run build -w apps/company` first): every href/src on every page, internal and external.
// usage: node apps/company/scripts/link-audit.mjs [--external]   (--external also fetches each external URL once)
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const OUT = new URL('../out', import.meta.url).pathname;
const walk = d =>
  readdirSync(d).flatMap(f =>
    statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]
  );
const pages = walk(OUT).filter(f => f.endsWith('.html'));
const bad = [];
const external = new Map();
let internal = 0;

for (const f of pages) {
  const html = readFileSync(f, 'utf8');
  const page = f.slice(OUT.length) || '/';
  for (const m of html.matchAll(/(?:href|src|action)="([^"]*)"/g)) {
    const u = m[1];
    if (u === '#' || u === '') bad.push(`${page}: dead anchor "${u}"`);
    else if (u.startsWith('#') || u.startsWith('mailto:') || u.startsWith('tel:')) continue;
    else if (u.startsWith('/')) {
      internal++;
      const clean = u.split('#')[0].split('?')[0];
      const ok =
        existsSync(join(OUT, clean)) && statSync(join(OUT, clean)).isFile()
          ? true
          : existsSync(join(OUT, clean, 'index.html'));
      if (!ok) bad.push(`${page}: missing internal ${u}`);
    } else if (/^https?:/.test(u)) {
      const k = u.split('#')[0];
      external.set(k, (external.get(k) ?? new Set()).add(page));
    }
  }
}
console.log(`pages ${pages.length}, internal links ${internal}, unique external ${external.size}`);
if (process.argv.includes('--external')) {
  for (const [u, from] of [...external].sort()) {
    if (u.includes('/api/v1/public/contact/enquiry')) {
      console.log(`POST-only  ${u} (form endpoint)`);
      continue;
    }
    try {
      const r = await fetch(u, {
        method: 'GET',
        redirect: 'follow',
        headers: { 'user-agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(15000),
      });
      console.log(`${r.status}  ${u}${r.url !== u ? ' -> ' + r.url : ''}  (${from.size} pages)`);
    } catch (e) {
      console.log(`ERR  ${u}  ${e.message}`);
    }
  }
}
if (bad.length) {
  console.log(bad.join('\n'));
  process.exit(1);
}
console.log('internal links: all resolve, no dead anchors');
