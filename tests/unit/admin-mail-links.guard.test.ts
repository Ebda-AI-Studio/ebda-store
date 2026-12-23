// @repo-wide-guard
/**
 * A button in a mail that opens no page is a dead end nobody sees in the app. Every admin path the API writes must be a
 * route of the admin app: after `config.adminUrl` a top-level one, after a template's own `adminUrl` a store one (the
 * sender prefixes `/stores/<id>`).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '../..');
const APP = join(ROOT, 'apps/admin/src/app');
const API = join(ROOT, 'apps/api/src');

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === 'modules' ? [] : sources(path);
    return e.name.endsWith('.ts') && !e.name.includes('.test.') ? [path] : [];
  });

function deadLinks(pattern: RegExp, base: string): string[] {
  return sources(API).flatMap(file =>
    [...readFileSync(file, 'utf8').matchAll(pattern)]
      .filter(m => !existsSync(join(base, m[1])))
      .map(m => `${file.slice(ROOT.length + 1)}: /${m[1]}`)
  );
}

describe('admin links written by the API', () => {
  it('after config.adminUrl there is a page of the admin app', () => {
    expect(deadLinks(/\$\{config\.adminUrl\}\/([a-z][a-z-]*)/g, APP)).toEqual([]);
  });

  it('after a template’s own adminUrl there is a store page', () => {
    expect(deadLinks(/\.adminUrl\)\}\/([a-z][a-z-]*)/g, join(APP, 'stores/[id]'))).toEqual([]);
  });
});
