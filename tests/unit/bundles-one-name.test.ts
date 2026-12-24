/** One name everywhere: the English admin and help say "bundle", never "product set" (the Arabic has one name too). */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '../..');
const OTHER_NAME =
  /product sets?\b|\b(add|selling|delete) (a|your first|the)? ?sets?\b|coupons or sets/i;

describe('the English name of a bundle', () => {
  it('is the same in the admin texts and the help pages', () => {
    const help = join(root, 'apps/help/content/en');
    const files = [
      join(root, 'apps/admin/src/i18n/messages/en.json'),
      // the help tree has folders (whatsapp/): every page in them too
      ...readdirSync(help, { recursive: true, encoding: 'utf8' })
        .filter(f => f.endsWith('.mdx'))
        .map(f => join(help, f)),
    ];
    const found = files.flatMap(f =>
      readFileSync(f, 'utf8')
        .split('\n')
        .flatMap((line, i) => (OTHER_NAME.test(line) ? [`${f.slice(root.length)}:${i + 1}`] : []))
    );
    expect(found).toEqual([]);
  });
});
