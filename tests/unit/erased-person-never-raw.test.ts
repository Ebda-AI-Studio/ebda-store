/**
 * The words an erasure stores ("Deleted User", "Erased User") are data: no staff screen may show them as a name.
 * A screen shows a person through the shared helpers, so this fails when one joins the two name fields by hand
 * or prints the stored words itself.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isErasedName, shownEmail } from '../../packages/shared/src/people';

const APPS = join(__dirname, '../../apps');
const HAND_JOINED =
  /\$\{[^}]*\.firstName[^}]*\}\s*\$\{[^}]*\.lastName|\{[\w.?]*\.firstName\}\s*(\{' '\}\s*)?\{[\w.?]*\.lastName\}|\[[^\]]*\.firstName,[^\]]*\.lastName/g;

// An erased order keeps no name in its address (`{ anonymized: true }`), so joining an address's name is safe.
const joinsAPerson = (text: string) =>
  (text.match(HAND_JOINED) ?? []).some(m => !/\b(addr|ship)\??\./.test(m));

const sources = (app: string) =>
  readdirSync(join(APPS, app, 'src'), { recursive: true, encoding: 'utf8' })
    .filter(f => /\.tsx?$/.test(f) && !/\.test\./.test(f))
    .map(f => ({ file: `${app}/${f}`, text: readFileSync(join(APPS, app, 'src', f), 'utf8') }));

describe('an erased person', () => {
  const files = [...sources('admin'), ...sources('orders')];

  it('is read from screens that exist', () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it('has no screen that joins a name by hand', () => {
    // the helpers that do the joining, and the reader's own name in the sidebar
    const allowed = /lib\/(people|format|audit-labels)\.ts$|SidebarFooter\.tsx$/;
    expect(
      files.filter(f => !allowed.test(f.file) && joinsAPerson(f.text)).map(f => f.file)
    ).toEqual([]);
  });

  it('has no screen that writes the stored words', () => {
    expect(
      files.filter(f => /['"`>](Deleted|Erased) User['"`<]/.test(f.text)).map(f => f.file)
    ).toEqual([]);
  });

  it('is not asked to type the placeholder address to confirm an erasure', () => {
    const page = files.find(f => f.file.endsWith('customers/[customerKey]/page.tsx'));
    expect(page?.text).toContain('confirmValue={shownEmail(customer.email) ||');
  });

  it('is known by the joined name the API sends, and by the placeholder address', () => {
    expect(isErasedName('Deleted User')).toBe(true);
    expect(isErasedName('Erased User')).toBe(true);
    expect(isErasedName('Mona Ali')).toBe(false);
    expect(shownEmail('erased-1@anonymized.local')).toBe('');
    expect(shownEmail('mona@example.com')).toBe('mona@example.com');
  });
});
