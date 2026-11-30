import { readFileSync } from 'node:fs';
import path from 'node:path';
import { LOOK_FONTS } from './looks-fonts';
import { parseFragment } from './looks-frag';
import type { DemoTemplate } from './site';

/** Drops every top-level rule (or at-rule block) whose text mentions one of `drop`; the rest passes through. */
function dropRules(css: string, drop: string[]): string {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        const rule = css.slice(start, i + 1);
        if (!drop.some(d => rule.includes(d))) out.push(rule);
        start = i + 1;
      }
    }
  }
  return out.join('') + css.slice(start);
}

/**
 * The first look of a template's own mini-store (public/looks/<template>.html, the same file the home page
 * showcase renders), cut down to what that one look needs: its markup, only its CSS, and the font link.
 * Read at build time (cwd is apps/marketing under `next build`, the repo root under vitest).
 */
export function verticalPreview(template: DemoTemplate): {
  css: string;
  html: string;
  fontHref: string | null;
} {
  let raw = '';
  for (const base of ['public', 'apps/marketing/public']) {
    try {
      raw = readFileSync(path.join(process.cwd(), base, 'looks', `${template}.html`), 'utf8');
      break;
    } catch {
      /* try the next base */
    }
  }
  if (!raw) throw new Error(`vertical preview: public/looks/${template}.html not found`);
  const { css, looks } = parseFragment(raw);
  const fams = LOOK_FONTS[template as keyof typeof LOOK_FONTS];
  return {
    css: dropRules(css, [`#ph-${template}-b`, `#ph-${template}-c`])
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\s*([{};,>])\s*/g, '$1')
      .replace(/\s+/g, ' ')
      .trim(),
    html: looks[0] ?? '',
    fontHref: fams
      ? `https://fonts.googleapis.com/css2?${fams.map(f => `family=${f}`).join('&')}&display=swap`
      : null,
  };
}
