/**
 * Findings 65 + 67: the editor-scoped focus / selection / scrollbar / numerals rules and the ONE
 * enter recipe live in globals.css, are scoped (never global), and are off under reduced motion;
 * the editor surfaces carry the recipe classes. jsdom has no layout, so this reads the source.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(__dirname, '../../../../../styles/globals.css'), 'utf8');
const src = (f: string) => readFileSync(join(__dirname, f), 'utf8');
const editorCss = css.slice(css.indexOf('Visual editor premium pass'));

describe('65: editor chrome tokens are scoped to .editor-shell', () => {
  it('one gold ring from --ring, selection tint, thin scrollbars, tabular numerals', () => {
    expect(editorCss).toMatch(/\.editor-shell :focus-visible \{[^}]*hsl\(var\(--ring\)\)/);
    expect(editorCss).toMatch(/\.editor-shell ::selection \{[^}]*var\(--primary\)/);
    expect(editorCss).toMatch(/scrollbar-width: thin/);
    expect(editorCss).toMatch(/input\[type='number'\][^{]*\{[^}]*tabular-nums/);
  });
  it('every rule in the block is scoped to the editor shell or an editor-motion class', () => {
    const selectors = [...editorCss.matchAll(/^([.\[@][^{\n]*)\{/gm)].map(m => m[1].trim());
    const unscoped = selectors.filter(
      s => !/^(\.editor-|@keyframes|@media|\[dir=)/.test(s) && !s.startsWith('.editor-shell')
    );
    expect(unscoped).toEqual([]);
  });
  it('the editor root carries the scope class', () => {
    expect(src('BuilderEditor.tsx')).toContain('editor-shell');
  });
});

describe('67: one enter recipe, 150-250ms, off under reduced motion', () => {
  it('uses the motion tokens (150 / 200ms, the shared ease) and nothing longer', () => {
    // the admin tokens resolve to the foundation tokens: 150 / 200ms and the shared ease
    expect(css).toMatch(/--dur-fast: var\(--ebda-dur-fast\)/);
    expect(css).toMatch(/--dur-base: var\(--ebda-dur-base\)/);
    const foundation = readFileSync(
      join(__dirname, '../../../../../../../../packages/shared/src/foundation/tokens.css'),
      'utf8'
    );
    expect(foundation).toMatch(/--ebda-dur-fast: 150ms/);
    expect(foundation).toMatch(/--ebda-dur-base: 200ms/);
    expect(foundation).toContain('--ebda-ease: cubic-bezier(0.2, 0, 0, 1)');
    const used = [...editorCss.matchAll(/animation: [\w-]+ var\(--dur-(\w+)\)/g)].map(m => m[1]);
    expect(used.length).toBeGreaterThanOrEqual(4);
    expect(used.every(d => d === 'fast' || d === 'base')).toBe(true);
  });
  it('every recipe class is disabled under prefers-reduced-motion', () => {
    const reduced = editorCss.slice(editorCss.indexOf('prefers-reduced-motion'));
    for (const c of [
      '.editor-motion-pop',
      '.editor-motion-dialog[open]',
      '.editor-motion-drawer-start',
      '.editor-motion-drawer-end',
    ])
      expect(reduced).toContain(c);
    expect(reduced).toMatch(/animation: none/);
  });
  it('popovers, menus, dialogs and drawers carry the recipe', () => {
    expect(src('ConfirmDialog.tsx')).toContain('editor-motion-dialog');
    expect(src('AddSectionDialog.tsx')).toContain('editor-motion-dialog');
    expect(src('ShortcutSheet.tsx')).toContain('editor-motion-dialog');
    const ed = src('BuilderEditor.tsx');
    expect(ed).toContain('editor-motion-drawer-start');
    expect(ed).toContain('editor-motion-drawer-end');
  });
});

describe('skip links never overlap the header (the project selector)', () => {
  it('the admin shell skip link is in the flow (sticky row) while the editor is mounted, keeping the gold ring', () => {
    const rule = css.slice(
      css.indexOf("body:has(.editor-shell) a[href='#admin-main-content']:focus")
    );
    const block = rule.slice(0, rule.indexOf('}'));
    expect(block).toContain('position: sticky');
    expect(block).not.toMatch(/position:\s*absolute/);
    expect(block).toContain('hsl(var(--ring))');
    // start / end logical only: the same in ar and en, at 390 and 1280
    expect(block).not.toMatch(/\b(left|right):/);
  });
  it("the editor's own skip row is in the flow when focused, not absolutely placed over the header", () => {
    const ed = src('BuilderEditor.tsx');
    const row = ed.slice(
      ed.indexOf('data-testid="editor-skip-row"') - 400,
      ed.indexOf('data-testid="editor-skip-row"')
    );
    expect(row).toContain('focus-within:not-sr-only');
    expect(row).not.toContain('focus-within:absolute');
  });
});

describe('the enter motion never widens the document (EDITOR-MOBILE-1)', () => {
  it('the editor shell clips horizontal overflow, so a drawer sliding in from 16px off cannot', () => {
    expect(editorCss).toMatch(/\.editor-shell \{[^}]*overflow-x: clip/);
    expect(editorCss).toMatch(/translateX\(16px\)/);
  });
});
