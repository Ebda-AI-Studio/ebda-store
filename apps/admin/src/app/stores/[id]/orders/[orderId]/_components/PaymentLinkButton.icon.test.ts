import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// First live Bosta order (2026-12-14): the "Payment Link" button drew two squashed loops, because a hand-copied
// chain path overshot its 24x24 box. The button uses the library icon, sized with the label.
describe('PaymentLinkButton icon', () => {
  const src = readFileSync(join(__dirname, 'PaymentLinkButton.tsx'), 'utf8');
  it('uses the Link2 icon at 16px, not a hand-copied path', () => {
    expect(src).toMatch(/import \{ Link2 \} from 'lucide-react'/);
    expect(src).not.toContain('M13.828 10.172');
    expect(src.match(/<Link2 className="h-4 w-4/g)).toHaveLength(2);
  });
});
