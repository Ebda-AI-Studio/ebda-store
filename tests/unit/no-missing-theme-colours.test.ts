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
  it.each(['apps/admin', 'apps/orders'])(
    '%s uses no popover colour (not a token of this app)',
    app => {
      const config = readFileSync(join(root, app, 'tailwind.config.js'), 'utf8');
      expect(config).not.toMatch(/popover/); // if it is ever defined, this test is the place to relax
      const users = walk(join(root, app, 'src'))
        .filter(f => /(bg|text|border)-popover/.test(readFileSync(f, 'utf8')))
        .map(f => f.replace(root, ''));
      expect(users).toEqual([]);
    }
  );
});
