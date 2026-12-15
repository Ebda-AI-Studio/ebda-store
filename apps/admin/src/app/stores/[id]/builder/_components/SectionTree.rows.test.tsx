// @vitest-environment jsdom
/**
 * B5.1 + B5.2: the section row. 44 px, grip + name + visibility toggle + more menu, everything
 * reachable by keyboard; a pinned row keeps only the Lock; a hidden row is muted with the «مخفي» tag
 * and never struck through; delete asks once inline for 4 s.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import {
  defaultPageDocument,
  layoutToDefinition,
  reduceDocument,
  resolveLayoutSettings,
} from '@ebda/shared';

vi.mock('next-intl', () => {
  const t = Object.assign((key: string) => key, { has: () => true });
  return { useTranslations: () => t, useLocale: () => 'en' };
});
vi.mock('@/i18n/useT', () => ({
  useT: () => (k: string, v?: Record<string, unknown>) => (v?.name ? `${k}:${v.name}` : k),
}));

import { SectionTree } from './SectionTree';

const base = layoutToDefinition(resolveLayoutSettings({}, 'qamar'));
const id = base.sections[1].id;
const hiddenDoc = reduceDocument(base, { type: 'setSectionHidden', id, hidden: true }).doc;

function mount(doc = base, over: Partial<React.ComponentProps<typeof SectionTree>> = {}) {
  const props = {
    doc,
    selection: null,
    onSelect: vi.fn(),
    onFocusCanvas: vi.fn(),
    dispatch: vi.fn(),
    onAddSection: vi.fn(),
    ...over,
  };
  render(<SectionTree {...props} />);
  return props;
}
const row = () => screen.getByTestId(`tree-row-${id}`);

beforeEach(() => {
  // jsdom has no CSS.escape; the tree scrolls the selected row into view with it
  (window as unknown as { CSS: { escape: (s: string) => string } }).CSS ??= { escape: s => s };
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe('section row', () => {
  it('is 44 px with a selected tint, a truncating name with a title, and no strike-through', () => {
    mount(base, { selection: { sectionId: id } });
    const box = row().firstElementChild as HTMLElement;
    expect(box.className).toContain('h-11');
    expect(box.className).toContain('bg-primary/15');
    expect(box.className).toContain('text-primary-ink');
    const name = screen.getByTestId(`tree-select-${id}`);
    expect(name.getAttribute('title')).toBeTruthy();
    expect(name.querySelector('.truncate')).not.toBeNull();
    expect(row().innerHTML).not.toContain('line-through');
  });

  it('the drag grip is a 44 px target for a mouse too, not only for a finger', () => {
    mount();
    const grip = row().querySelector('[data-ui="handle"]') as HTMLElement;
    expect(grip.className).toContain('min-h-11');
    expect(grip.className).toContain('min-w-11');
    expect(grip.className).not.toContain('min-h-6');
  });

  it('the visibility toggle is always there, aria-pressed, and posts the same action as before', () => {
    const { dispatch } = mount();
    const toggle = within(row()).getByRole('button', { name: /^hide:/ });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(toggle.className).not.toMatch(/opacity-0|hidden group-hover/);
    fireEvent.click(toggle);
    expect(dispatch).toHaveBeenCalledWith({ type: 'setSectionHidden', id, hidden: true });
  });

  it('a hidden row: muted name, EyeOff toggle pressed, «hiddenTag» pill, never line-through', () => {
    const { dispatch } = mount(hiddenDoc);
    const name = screen.getByTestId(`tree-select-${id}`);
    expect(name.className).toContain('text-muted-foreground');
    expect(name.className).not.toContain('line-through');
    const tag = within(row()).getByTestId('tree-hidden-tag');
    expect(tag.textContent).toBe('hiddenTag');
    expect(tag.className).toContain('bg-muted');
    expect(tag.className).toContain('h-5');
    expect(tag.className).toContain('rounded-full');
    expect(row().innerHTML).not.toContain('line-through');
    const toggle = within(row()).getByRole('button', { name: /^show:/ });
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(toggle);
    expect(dispatch).toHaveBeenCalledWith({ type: 'setSectionHidden', id, hidden: false });
  });

  it('a pinned row keeps only the Lock with its tooltip: no toggle, no menu', () => {
    const cart = defaultPageDocument('cart');
    const main = cart.sections.find(n => n.type === 'cart-main')!;
    mount(cart);
    const lock = screen.getByTestId(`tree-pinned-${main.id}`);
    expect(lock.getAttribute('title')).toBe('pinned');
    expect(lock.getAttribute('role')).toBe('img');
    const r = screen.getByTestId(`tree-row-${main.id}`);
    expect(within(r).queryByTestId('tree-more')).toBeNull();
    expect(within(r).queryByRole('button', { name: /^hide:/ })).toBeNull();
    // no move buttons either (the brief's Lock replaces the controls) ...
    expect(within(r).queryByRole('button', { name: /^move(Up|Down)/ })).toBeNull();
  });

  it('a pinned row still moves by keyboard (Alt+Arrow) exactly as before', () => {
    const cart = defaultPageDocument('cart');
    const main = cart.sections.find(n => n.type === 'cart-main')!;
    const { dispatch } = mount(cart);
    const name = screen.getByTestId(`tree-select-${main.id}`);
    fireEvent.keyDown(name, { key: 'ArrowDown', altKey: true });
    expect(dispatch).toHaveBeenCalledWith({ type: 'moveSection', id: main.id, toIndex: 1 });
    // first row: up is a no-op
    (dispatch as ReturnType<typeof vi.fn>).mockClear();
    fireEvent.keyDown(name, { key: 'ArrowUp', altKey: true });
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe('more menu', () => {
  const open = () => {
    const trigger = within(row()).getByTestId('tree-more');
    fireEvent.click(trigger);
    return trigger;
  };

  it('opens from the keyboard-reachable trigger and offers move, divider, delete', () => {
    mount();
    const trigger = open();
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const menu = screen.getByRole('menu');
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map(i => i.textContent)).toEqual(
      expect.arrayContaining(['menuUp', 'menuDown', 'menuDelete'])
    );
    expect(within(menu).getByRole('separator')).toBeTruthy();
  });

  it('moves and Escape returns focus to the trigger', () => {
    const { dispatch } = mount();
    const trigger = open();
    fireEvent.click(screen.getByTestId('tree-menu-down'));
    expect(dispatch).toHaveBeenCalledWith({ type: 'moveSection', id, toIndex: 2 });
    expect(screen.queryByRole('menu')).toBeNull();
    open();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('first and last rows have aria-disabled move items that do nothing', () => {
    const first = base.sections[0].id;
    const { dispatch } = mount();
    fireEvent.click(within(screen.getByTestId(`tree-row-${first}`)).getByTestId('tree-more'));
    const up = screen.getByTestId('tree-menu-up');
    expect(up.getAttribute('aria-disabled')).toBe('true');
    expect(up.className).toContain('opacity-50');
    fireEvent.click(up);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('delete asks inline: the item turns into confirm + cancel, 4 s, then back', () => {
    const { dispatch } = mount();
    open();
    fireEvent.click(screen.getByTestId('tree-menu-delete'));
    expect(dispatch).not.toHaveBeenCalled();
    expect(screen.getByTestId('tree-menu-delete-confirm').textContent).toBe('menuDeleteConfirm');
    expect(screen.getByTestId('tree-menu-delete-cancel').textContent).toBe('menuDeleteCancel');
    act(() => void vi.advanceTimersByTime(4100));
    expect(screen.queryByTestId('tree-menu-delete-confirm')).toBeNull();
    expect(screen.getByTestId('tree-menu-delete')).toBeTruthy();
    fireEvent.click(screen.getByTestId('tree-menu-delete'));
    fireEvent.click(screen.getByTestId('tree-menu-delete-cancel'));
    expect(screen.getByTestId('tree-menu-delete')).toBeTruthy();
    fireEvent.click(screen.getByTestId('tree-menu-delete'));
    fireEvent.click(screen.getByTestId('tree-menu-delete-confirm'));
    expect(dispatch).toHaveBeenCalledWith({ type: 'removeSection', id });
  });

  it('opens on the first ENABLED item (the first row has Move up aria-disabled)', () => {
    const first = base.sections[0].id;
    mount();
    fireEvent.click(within(screen.getByTestId(`tree-row-${first}`)).getByTestId('tree-more'));
    expect(screen.getByTestId('tree-menu-up').getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(screen.getByTestId('tree-menu-down'));
  });

  it('Alt+Arrow from the trigger while the menu is open still moves the row', () => {
    const { dispatch } = mount();
    const trigger = within(row()).getByTestId('tree-more');
    fireEvent.click(trigger);
    fireEvent.keyDown(trigger, { key: 'ArrowUp', altKey: true });
    expect(dispatch).toHaveBeenCalledWith({ type: 'moveSection', id, toIndex: 0 });
  });

  it('Alt+Arrow inside the open menu does not move the row', () => {
    const { dispatch } = mount();
    open();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'ArrowUp', altKey: true });
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe('Alt+Arrow', () => {
  it('moves the row from the grip, the toggle and the name alike', () => {
    const { dispatch } = mount();
    fireEvent.keyDown(within(row()).getByRole('button', { name: /^drag:/ }), {
      key: 'ArrowUp',
      altKey: true,
    });
    expect(dispatch).toHaveBeenCalledWith({ type: 'moveSection', id, toIndex: 0 });
    fireEvent.keyDown(within(row()).getByRole('button', { name: /^hide:/ }), {
      key: 'ArrowDown',
      altKey: true,
    });
    expect(dispatch).toHaveBeenCalledWith({ type: 'moveSection', id, toIndex: 2 });
  });
});
