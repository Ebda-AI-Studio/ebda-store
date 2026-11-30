// @vitest-environment jsdom
/**
 * B5.3 pane folding: saved choice persists (and a throwing localStorage never breaks it), the laptop default
 * applies only without a saved choice, `[` / `]` fold the panes but never while typing, and selecting a
 * section unfolds the settings pane.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, renderHook } from '@testing-library/react';
import { usePaneFold } from './use-pane-fold';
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

beforeEach(() => {
  storage();
  setWidth(1512);
});
afterEach(cleanup);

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
    const { result } = mount();
    expect(result.current.folded).toEqual({ start: false, end: false });
  });

  it('starts the settings pane folded on a 1280 laptop, and the saved choice wins', () => {
    setWidth(1280);
    expect(mount().result.current.folded).toEqual({ start: false, end: true });
    cleanup();
    writePaneCollapsed('end', false);
    expect(mount().result.current.folded.end).toBe(false);
    cleanup();
    setWidth(1512);
    writePaneCollapsed('end', true);
    writePaneCollapsed('start', true);
    expect(mount().result.current.folded).toEqual({ start: true, end: true });
  });

  it('toggle saves the choice; a blocked storage still folds for the session', () => {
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
    act(() => void fireEvent.keyDown(document.body, { key: '[' }));
    expect(result.current.folded).toEqual({ start: true, end: false });
    act(() => void fireEvent.keyDown(document.body, { key: ']' }));
    expect(result.current.folded).toEqual({ start: true, end: true });
    act(() => void fireEvent.keyDown(document.body, { key: '[' }));
    expect(result.current.folded.start).toBe(false);
  });

  it('ignores the shortcuts while typing in a field, with a modifier, or on a phone', () => {
    const { result } = mount();
    const input = document.createElement('input');
    const area = document.createElement('textarea');
    const edit = document.createElement('div');
    edit.setAttribute('contenteditable', 'true');
    document.body.append(input, area, edit);
    for (const el of [input, area, edit]) act(() => void fireEvent.keyDown(el, { key: '[' }));
    act(() => void fireEvent.keyDown(document.body, { key: '[', metaKey: true }));
    setWidth(390);
    act(() => void fireEvent.keyDown(document.body, { key: ']' }));
    expect(result.current.folded).toEqual({ start: false, end: false });
    input.remove();
    area.remove();
    edit.remove();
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
