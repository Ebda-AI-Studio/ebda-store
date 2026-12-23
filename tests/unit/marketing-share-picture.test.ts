import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

// row 4117: the shared link picture is night + gold, says the button's own words in each language, and has no lantern
const app = path.resolve(__dirname, '../../apps/marketing');
const read = (file: string) => readFileSync(path.join(app, file), 'utf8');

describe('the marketing share picture', () => {
  const script = read('scripts/make-og.mjs');

  it('is drawn on the night ground and shows no lantern photo', () => {
    expect(script).toContain("NIGHT = '#0A0B0C'");
    expect(script).not.toContain('sb__hero');
  });

  it('says the sign-up button words, in Arabic and in English', () => {
    const content = read('src/lib/content.ts');
    for (const words of ['افتح متجرك', 'Open your store']) {
      expect(content).toContain(words);
      expect(script).toContain(words);
    }
  });

  it('ships one picture per language and serves both', () => {
    for (const file of ['og.png', 'og-en.png']) {
      expect(existsSync(path.join(app, 'public', file))).toBe(true);
      expect(read('public/_headers')).toContain(`/${file}`);
    }
  });
});
