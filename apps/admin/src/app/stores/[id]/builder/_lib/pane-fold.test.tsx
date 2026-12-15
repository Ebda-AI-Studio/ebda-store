// @vitest-environment jsdom
/**
 * B5.3 pane folding: saved choice persists (and a throwing localStorage never breaks it), the laptop default
 * applies on the FIRST render and only without a saved choice, `[` / `]` fold the panes but never while typing,
 * composing, repeating or over a dialog, selecting a section unfolds the settings pane, and focus follows the
 * fold (never lost to <body>) with aria-expanded / aria-controls on the buttons.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { usePaneFold } from './use-pane-fold';
import { PaneToggleButton } from '../_components/PaneToggleButton';
import { laptopDefaultCollapsed, readPaneCollapsed, writePaneCollapsed } from './pane-width';

function storage(throwing = false) {
  const m = new Map<string, string>();
  const guard = () => {
    if (throwing) throw new Error('blocked');
  };
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => (guard(), m.has(k) ? m.get(k)! : null),
      setItem: (k: string, v: string) => (guard(), void m.set(k, String(v))),
      removeItem: (k: string) => (guard(), void m.delete(k)),
      clear: () => m.clear(),
    },
  });
  return m;
}
const setWidth = (w: number) =>
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: w });
const key = (el: Element | Document, init: KeyboardEventInit) =>
  act(() => void fireEvent.keyDown(el, init));

beforeEach(() => {
  storage();
  setWidth(1512);
});
afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('laptopDefaultCollapsed', () => {
  const base = { windowWidth: 1280, device: 'desktop' as const, hasSelection: false };
  it('folds on a < 1440 window, desktop device, nothing selected', () => {
    expect(laptopDefaultCollapsed(base)).toBe(true);
  });
  it.each([
    ['a 1440 window', { ...base, windowWidth: 1440 }],
    ['the tablet device', { ...base, device: 'tablet' as const }],
    ['the mobile device', { ...base, device: 'mobile' as const }],
    ['a selected section', { ...base, hasSelection: true }],
  ])('does not fold for %s', (_n, o) => expect(laptopDefaultCollapsed(o)).toBe(false));
});

describe('saved fold state', () => {
  it('round-trips beside the pane widths', () => {
    const m = storage();
    writePaneCollapsed('end', true);
    expect(m.get('ebda.builder.pane.end.collapsed')).toBe('1');
    expect(readPaneCollapsed('end')).toBe(true);
    writePaneCollapsed('end', false);
    expect(readPaneCollapsed('end')).toBe(false);
    expect(readPaneCollapsed('start')).toBeNull();
  });
  it('never throws when localStorage does', () => {
    storage(true);
    expect(() => writePaneCollapsed('end', true)).not.toThrow();
    expect(readPaneCollapsed('end')).toBeNull();
  });
});

describe('usePaneFold', () => {
  const mount = (sel: string | null = null) =>
    renderHook(({ s }) => usePaneFold(s, () => 'desktop'), { initialProps: { s: sel } });

  it('opens both panes on a 1512 window', () => {
    expect(mount().result.current.folded).toEqual({ start: false, end: false });
  });

  it('the laptop rule is already in the FIRST render (no open-then-shut flash)', () => {
    setWidth(1280);
    const seen: boolean[] = [];
    function Probe() {
      seen.push(usePaneFold(null, () => 'desktop').folded.end);
      return null;
    }
    render(<Probe />);
    expect(seen[0]).toBe(true);
    expect(seen.every(Boolean)).toBe(true);
  });

  it('a saved choice wins over the laptop default', () => {
    setWidth(1280);
    writePaneCollapsed('end', false);
    expect(mount().result.current.folded.end).toBe(false);
    cleanup();
    setWidth(1512);
    writePaneCollapsed('end', true);
    writePaneCollapsed('start', true);
    expect(mount().result.current.folded).toEqual({ start: true, end: true });
  });

  it('toggle saves the choice once, outside any state updater; blocked storage still folds', () => {
    const m = storage();
    const { result } = mount();
    act(() => result.current.toggle('start'));
    expect(result.current.folded.start).toBe(true);
    expect(m.get('ebda.builder.pane.start.collapsed')).toBe('1');
    cleanup();
    storage(true);
    const r2 = mount();
    act(() => r2.result.current.toggle('end'));
    expect(r2.result.current.folded.end).toBe(true);
  });

  it('[ and ] toggle the sections and settings panes', () => {
    const { result } = mount();
    key(document.body, { key: '[' });
    expect(result.current.folded).toEqual({ start: true, end: false });
    key(document.body, { key: ']' });
    expect(result.current.folded).toEqual({ start: true, end: true });
    key(document.body, { key: '[' });
    expect(result.current.folded.start).toBe(false);
  });

  it('ignores the shortcuts in fields, editors, IME, repeat, modifiers, phones and over a dialog', () => {
    const { result } = mount();
    const mk = (tag: string, attrs: Record<string, string> = {}) => {
      const el = document.createElement(tag);
      for (const k in attrs) el.setAttribute(k, attrs[k]);
      document.body.append(el);
      return el;
    };
    const blockers = [
      mk('input'),
      mk('textarea'),
      mk('select'),
      mk('div', { contenteditable: 'true' }),
      mk('div', { contenteditable: 'plaintext-only' }),
      mk('div', { contenteditable: '' }),
      mk('div', { role: 'textbox' }),
    ];
    for (const el of blockers) key(el, { key: '[' });
    key(document.body, { key: '[', isComposing: true });
    key(document.body, { key: '[', repeat: true });
    key(document.body, { key: '[', metaKey: true });
    expect(result.current.folded).toEqual({ start: false, end: false });
    const dlg = mk('div', { 'aria-modal': 'true' });
    key(document.body, { key: '[' });
    expect(result.current.folded.start).toBe(false);
    dlg.remove();
    setWidth(390);
    key(document.body, { key: ']' });
    expect(result.current.folded).toEqual({ start: false, end: false });
  });

  it('selecting a section unfolds the settings pane without saving', () => {
    const m = storage();
    setWidth(1280);
    const { result, rerender } = mount();
    expect(result.current.folded.end).toBe(true);
    rerender({ s: 'sec-1' });
    expect(result.current.folded.end).toBe(false);
    expect(m.has('ebda.builder.pane.end.collapsed')).toBe(false);
  });
});

describe('fold buttons: aria and focus', () => {
  function Shell() {
    const { folded, toggle } = usePaneFold(null, () => 'desktop');
    return (
      <div dir="ltr">
        <aside id="sections" data-resizable-pane="start">
          <PaneToggleButton
            mode="close"
            side="start"
            rtl={false}
            label="Close sections"
            shortcut="["
            controls="sections"
            onClick={() => toggle('start')}
          />
        </aside>
        <main>
          {folded.start && (
            <PaneToggleButton
              mode="open"
              side="start"
              rtl={false}
              label="Open sections"
              shortcut="["
              controls="sections"
              onClick={() => toggle('start')}
            />
          )}
          <input data-testid="field" />
        </main>
      </div>
    );
  }

  it('close = aria-expanded true, open = false, both aria-controls the pane id', () => {
    render(<Shell />);
    const close = screen.getByTestId('pane-close-start');
    expect(close.getAttribute('aria-expanded')).toBe('true');
    expect(close.getAttribute('aria-controls')).toBe('sections');
    fireEvent.click(close);
    const open = screen.getByTestId('pane-open-start');
    expect(open.getAttribute('aria-expanded')).toBe('false');
    expect(open.getAttribute('aria-controls')).toBe('sections');
  });

  it('after closing, focus lands on the open button; after opening, back on the close button', () => {
    render(<Shell />);
    screen.getByTestId('pane-close-start').focus();
    fireEvent.click(screen.getByTestId('pane-close-start'));
    expect(document.activeElement).toBe(screen.getByTestId('pane-open-start'));
    fireEvent.click(screen.getByTestId('pane-open-start'));
    expect(document.activeElement).toBe(screen.getByTestId('pane-close-start'));
  });

  it('the [ key moves focus too when it was inside the pane, but leaves focus elsewhere alone', () => {
    render(<Shell />);
    screen.getByTestId('pane-close-start').focus();
    key(document.activeElement!, { key: '[' });
    expect(document.activeElement).toBe(screen.getByTestId('pane-open-start'));
    fireEvent.click(screen.getByTestId('pane-open-start'));
    const field = screen.getByTestId('field');
    cleanup();
    render(<Shell />);
    const f2 = screen.getByTestId('field');
    f2.focus();
    expect(field).toBeTruthy();
    // typing field: shortcut ignored entirely, focus stays
    key(f2, { key: '[' });
    expect(document.activeElement).toBe(f2);
  });
});
