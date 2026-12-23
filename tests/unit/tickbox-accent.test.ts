/** Native tick boxes and radios in the merchant apps use the Ebda primary colour, not the browser's blue. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(path.resolve(__dirname, '../..', p), 'utf8');

describe('tick box and radio colour', () => {
  it.each(['apps/admin/src/styles/globals.css', 'apps/orders/src/app/globals.css'])(
    '%s sets it for every native one',
    file => {
      expect(read(file)).toMatch(
        /input\[type='checkbox'\],\s*input\[type='radio'\]\s*\{[^}]*accent-color:\s*hsl\(var\(--primary\)\);/
      );
    }
  );
});
