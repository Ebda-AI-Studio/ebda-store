import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const dir = join(__dirname, '../../apps/marketing/src/components');
const read = (file: string) => readFileSync(join(dir, file), 'utf8');

it('the notice brings its own styles to every page that shows it', () => {
  const notice = read('Notice.tsx');
  expect(notice).toMatch(/^import '.*\/foundation\/tokens\.css';$/m);
  expect(notice).toMatch(/^import '.*\/foundation\/tech\.css';$/m);
});

it('the notice stack is only built from that one component', () => {
  const users = readdirSync(dir).filter(f => f.endsWith('.tsx') && /ebda-notices/.test(read(f)));
  expect(users.length).toBeGreaterThan(0);
  for (const file of users) expect(read(file), file).toContain("from './Notice'");
});
