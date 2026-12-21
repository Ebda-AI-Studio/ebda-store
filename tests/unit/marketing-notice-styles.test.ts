import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const root = join(__dirname, '../..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');
const lines = (css: string) =>
  css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean);

it('/features styles the story notifications it plays', () => {
  const page = read('apps/marketing/src/components/FeaturesPage.tsx');
  expect(page).toContain("import '@/app/notice.css';");
});

it('the copied notification rules match the foundation line for line', () => {
  const own = lines(read('apps/marketing/src/app/notice.css'));
  const foundation = new Set(lines(read('packages/shared/src/foundation/tech.css')));
  const tokens = read('packages/shared/src/foundation/tokens.css') + [...foundation].join('\n');
  for (const line of own) {
    if (line.startsWith('--ebda-')) expect(tokens).toContain(line.slice(0, line.indexOf(';') + 1));
    else if (line !== '.ebda-notices {' && line !== '}') expect(foundation).toContain(line);
  }
});
