import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Register row 894 (tap targets under 44 px in the admin): the 24 px switches and the dashboard «View Profile» button (a 36 px `sm` button).
const read = (p: string) => readFileSync(path.join(__dirname, '../..', p), 'utf8');

describe('admin tap targets: switches and the dashboard profile link', () => {
  const css = read('apps/admin/src/styles/globals.css');
  const start = css.indexOf('Switches are 24px tall by design');
  const block = css.slice(start, start + 1800);

  it('a button or span switch gets a 44 px hit area through an invisible band, without changing how it is drawn', () => {
    expect(start).toBeGreaterThan(0);
    expect(block).toMatch(/@media \(max-width: 639px\), \(pointer: coarse\)/);
    expect(block).toMatch(
      /\[role='switch'\]:not\(input\):not\(\.absolute\):not\(\.fixed\):not\(\.sticky\)\s*\{\s*position: relative/
    );
    expect(block).toMatch(
      /\[role='switch'\]:not\(input\)::before\s*\{[^}]*content: '';[^}]*position: absolute;[^}]*inset-block: -0\.625rem/
    );
  });
  it('a native switch hidden inside a label makes the label the 44 px target', () => {
    expect(block).toMatch(
      /label:has\(input\[role='switch'\]\)\s*\{[^}]*min-height: 2\.75rem[^}]*align-items: center/
    );
  });

  // Every hand-built switch below was reported at 24 px. Each must still be one of the two covered shapes (a role="switch" button/span,
  // or an <input type="checkbox" role="switch"> inside a <label>), so the rule above reaches it. A switch rebuilt as a bare <div> or as
  // an unlabeled input would fall out of the rule, and this fails.
  const SWITCH_FILES = [
    'apps/admin/src/app/stores/[id]/payment-settings/_components/GatewayConnectCard.tsx',
    'apps/admin/src/app/stores/[id]/payment-settings/_components/ActiveMethodsStrip.tsx',
    'apps/admin/src/app/stores/[id]/shipping-carriers/_components/CarrierConnectCard.tsx',
    'apps/admin/src/app/stores/[id]/pwa/page.tsx',
    'apps/admin/src/app/stores/[id]/marketing-pixels/_components/PixelPlatformCard.tsx',
    'apps/admin/src/app/stores/[id]/shipping/_components/AreaRateEditor.tsx',
  ];
  for (const file of SWITCH_FILES) {
    it(`${file.split('/').pop()}: every switch is a covered shape`, () => {
      const src = read(file);
      const tags = [...src.matchAll(/<(\w+)\b[^<>]*?role="switch"/g)].map(m => m[1]);
      expect(tags.length).toBeGreaterThan(0);
      for (const tag of tags) {
        expect(['button', 'span', 'input']).toContain(tag);
        // a native switch is only covered while a <label> wraps it (the label is the target)
        if (tag === 'input') expect(src).toContain('<label');
      }
    });
  }

  it('«View Profile» on the store dashboard is a default (44 px) button, not the 36 px small one', () => {
    const src = read('apps/admin/src/app/stores/[id]/_components/StoreOwnerCard.tsx');
    expect(src).toMatch(/<Button variant="outline" className="w-full">/);
    expect(src).not.toMatch(/size="sm"/);
  });
});
