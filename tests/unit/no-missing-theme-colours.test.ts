/**
 * A colour class whose token the Tailwind config does not define paints nothing: `bg-popover` made the order page's "..."
 * menu see-through. The admin and the orders app may not use a surface colour class the config lacks.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '../..');
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap(n => {
    const p = join(dir, n);
    if (n === 'node_modules' || n === '.next') return [];
    return statSync(p).isDirectory() ? walk(p) : /\.(tsx|ts)$/.test(n) ? [p] : [];
  });

describe('surface colours exist', () => {
  it.each(['apps/admin', 'apps/orders'])('%s: every surface colour it uses is defined', app => {
    const config = readFileSync(join(root, app, 'tailwind.config.js'), 'utf8');
    const missing = walk(join(root, app, 'src')).flatMap(f =>
      [
        ...readFileSync(f, 'utf8').matchAll(
          /\b(?:bg|text|border)-(popover|card|muted|accent|secondary|background|foreground)\b/g
        ),
      ]
        .filter(([, token]) => !new RegExp(`\\b${token}: `).test(config))
        .map(([used]) => `${f.replace(root, '')}: ${used}`)
    );
    expect(missing).toEqual([]);
  });
});
