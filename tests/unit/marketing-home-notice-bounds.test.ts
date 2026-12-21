import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const read = (path: string) => readFileSync(join(__dirname, path), 'utf8');

it('uses the Foundation hero notice placement without a narrower local clamp (row 3486)', () => {
  const homeCss = read('../../apps/marketing/src/app/home-tech.css');
  const home = read('../../apps/marketing/src/components/Home.tsx');
  expect(home).toContain('foundation/tech.css');
  expect(home).toContain('className="ebda-events"');
  expect(homeCss).not.toMatch(/\.ebda-events[^{}]*\{[^}]*\bleft\s*:/s);
});
