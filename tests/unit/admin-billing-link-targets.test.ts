import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Register row "SMALL TEXT LINKS UNDER 44 px": «عايز أكتر؟» measured 21 px and «ارفع الإيصال الصح» 24 px on /billing.
const page = readFileSync(
  path.join(__dirname, '../..', 'apps/admin/src/app/stores/[id]/billing/page.tsx'),
  'utf8'
);

describe('admin billing page: every underlined link is a 44 px target', () => {
  // `href={...}` may hold `}` and `>` inside a template string; the class list is the part that matters here.
  const links = [...page.matchAll(/<(?:Link|a)\s[\s\S]*?className="([^"]*\bunderline\b[^"]*)"/g)];

  it('finds the links', () => {
    expect(links.length).toBeGreaterThanOrEqual(6);
  });

  it.each(links.map(m => [m[0].replace(/\s+/g, ' ').slice(0, 90), m[1]]))('%s', (_tag, classes) => {
    expect(classes.split(' ')).toContain('min-h-11');
  });
});
