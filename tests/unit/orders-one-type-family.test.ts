import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// DS-FONT-1 / D12-002 (register row 832): apps/orders loaded no IBM Plex Sans Arabic and fell back to the system font. It loads the
// one Ebda family the same way apps/admin does and puts it on the body through Tailwind's `font-sans`.
const read = (p: string) => readFileSync(path.join(__dirname, '../..', p), 'utf8');

describe('apps/orders uses the one Ebda type family (IBM Plex Sans Arabic)', () => {
  const layout = read('apps/orders/src/app/layout.tsx');
  it('the root layout loads IBM Plex Sans Arabic (arabic + latin) as --font-sans and puts it on the body', () => {
    expect(layout).toMatch(/import \{ IBM_Plex_Sans_Arabic \} from 'next\/font\/google'/);
    expect(layout).toMatch(/subsets: \['arabic', 'latin'\]/);
    expect(layout).toMatch(/variable: '--font-sans'/);
    expect(layout).toMatch(/<body className=\{`\$\{ibmPlexArabic\.variable\} [^`]*font-sans/);
  });
  it('tailwind sans is that variable, and no second family is loaded', () => {
    expect(read('apps/orders/tailwind.config.js')).toMatch(/sans: \['var\(--font-sans\)'/);
    expect(layout).not.toMatch(/Geist|Inter\b|Roboto/);
  });
});
