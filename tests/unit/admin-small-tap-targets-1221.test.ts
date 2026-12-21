import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Register row 894 (tap targets under 44 px in the admin): the 24 px switches and the dashboard «View Profile» button (a 36 px `sm` button).
const read = (p: string) => readFileSync(path.join(__dirname, '../..', p), 'utf8');

describe('admin tap targets: switches and the dashboard profile link', () => {
  const css = read('apps/admin/src/styles/globals.css');
  it('every switch gets a 44 px hit area on a phone through an invisible band, without changing how it is drawn', () => {
    const start = css.indexOf('Switches are 24px tall by design');
    expect(start).toBeGreaterThan(0);
    const block = css.slice(start, start + 900);
    expect(block).toMatch(
      /button\[role='switch'\]:not\(\.absolute\):not\(\.fixed\):not\(\.sticky\)\s*\{\s*position: relative/
    );
    expect(block).toMatch(
      /button\[role='switch'\]::before\s*\{[^}]*content: '';[^}]*position: absolute;[^}]*inset-block: -0\.625rem/
    );
  });
  it('«View Profile» on the store dashboard is a default (44 px) button, not the 36 px small one', () => {
    const src = read('apps/admin/src/app/stores/[id]/_components/StoreOwnerCard.tsx');
    expect(src).toMatch(/<Button variant="outline" className="w-full">/);
    expect(src).not.toMatch(/size="sm"/);
  });
});
