// @vitest-environment jsdom
/** Account menu (brief B3.2): the whole footer row is a menu button; arrow keys move, Escape returns focus. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('next/link', () => ({
  default: ({ href, children, ...r }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...r}>
      {children}
    </a>
  ),
}));
vi.mock('@/i18n/useT', () => ({
  useT: (ns?: string) => (key: string) => `${ns ? `${ns}.` : ''}${key}`,
}));
const enterFocusMode = vi.fn();
vi.mock('@/contexts/FocusModeContext', () => ({
  useFocusMode: () => ({ isFocused: false, enterFocusMode }),
}));
const openContactEbda = vi.fn();
vi.mock('@/components/support/ContactEbdaDialog', () => ({
  openContactEbda: (...a: unknown[]) => openContactEbda(...a),
}));

import { SidebarFooter } from './SidebarFooter';

const user = { firstName: 'Mona', lastName: 'Adel', email: 'mona@example.com' };
function setup(over: Partial<React.ComponentProps<typeof SidebarFooter>> = {}) {
  const onLogout = vi.fn();
  const onToggleTheme = vi.fn();
  render(
    <SidebarFooter
      isDark={false}
      onToggleTheme={onToggleTheme}
      user={user}
      onLogout={onLogout}
      storeId="s1"
      userRole="store_admin"
      {...over}
    />
  );
  return { onLogout, onToggleTheme, trigger: screen.getByRole('button', { name: /Mona/ }) };
}
const items = () => Array.from(document.querySelectorAll<HTMLElement>('[role^="menuitem"]'));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('account menu', () => {
  it('is ONE row (h-14) that is a menu button with the name and e-mail', () => {
    const { trigger } = setup();
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.textContent).toContain('mona@example.com');
    expect(trigger.parentElement?.className).toContain('h-14');
    // nothing but the row stands in the footer: no contact button, focus card or theme toggle outside the menu
    const menu = screen.getByRole('menu', { hidden: true });
    const outside = Array.from(trigger.parentElement!.querySelectorAll('button,a')).filter(
      el => !menu.contains(el)
    );
    expect(outside).toEqual([trigger]);
  });

  it('holds the items in order: role line, security, focus mode (checkbox), theme, contact, sign out', () => {
    setup();
    const menu = screen.getByRole('menu', { hidden: true });
    expect(menu.firstElementChild?.textContent).toBe('components.adminLayout.storeAdmin');
    expect(items().map(i => i.getAttribute('role'))).toEqual([
      'menuitem',
      'menuitemcheckbox',
      'menuitem',
      'menuitem',
      'menuitem',
    ]);
    expect(items().map(i => i.textContent)).toEqual([
      'components.adminLayout.accountMenu.security',
      'components.adminLayout.accountMenu.focus' + 'components.adminLayout.focusMode.focusModeHint',
      'components.adminLayout.accountMenu.themeLight',
      'components.adminLayout.accountMenu.contact',
      'components.adminLayout.accountMenu.logout',
    ]);
    expect(menu.querySelector('[role="separator"]')).toBeTruthy();
    expect(items()[0].getAttribute('href')).toBe('/account/security');
  });

  it('opens on click, focuses the first item, arrows/Home/End move (wrapping), Escape returns focus', () => {
    const { trigger } = setup();
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const list = items();
    expect(document.activeElement).toBe(list[0]);
    fireEvent.keyDown(list[0], { key: 'ArrowDown' });
    expect(document.activeElement).toBe(list[1]);
    fireEvent.keyDown(list[1], { key: 'ArrowUp' });
    fireEvent.keyDown(list[0], { key: 'ArrowUp' });
    expect(document.activeElement).toBe(list[list.length - 1]);
    fireEvent.keyDown(list[list.length - 1], { key: 'ArrowDown' });
    expect(document.activeElement).toBe(list[0]);
    fireEvent.keyDown(list[0], { key: 'End' });
    expect(document.activeElement).toBe(list[list.length - 1]);
    fireEvent.keyDown(list[list.length - 1], { key: 'Home' });
    expect(document.activeElement).toBe(list[0]);
    fireEvent.keyDown(list[0], { key: 'Escape' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
  });

  it('ArrowUp / ArrowDown on the closed row open the menu on the last / first item', () => {
    const { trigger } = setup();
    fireEvent.keyDown(trigger, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items()[items().length - 1]);
    cleanup();
    const second = setup();
    fireEvent.keyDown(second.trigger, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items()[0]);
  });

  it('runs the actions and closes with focus back on the row', () => {
    const { trigger, onLogout, onToggleTheme } = setup();
    fireEvent.click(trigger);
    fireEvent.click(items()[1]);
    expect(enterFocusMode).toHaveBeenCalledWith('s1');
    fireEvent.click(trigger);
    fireEvent.click(items()[2]);
    expect(onToggleTheme).toHaveBeenCalled();
    fireEvent.click(trigger);
    fireEvent.click(items()[3]);
    expect(openContactEbda).toHaveBeenCalled();
    fireEvent.click(trigger);
    fireEvent.click(items()[4]);
    expect(onLogout).toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);
  });

  it('without a store the menu drops focus mode and contact, and the theme label follows the theme', () => {
    setup({ storeId: null, isDark: true, userRole: 'super_admin' });
    expect(items().map(i => i.textContent)).toEqual([
      'components.adminLayout.accountMenu.security',
      'components.adminLayout.accountMenu.themeDark',
      'components.adminLayout.accountMenu.logout',
    ]);
    expect(screen.getByRole('menu', { hidden: true }).firstElementChild?.textContent).toBe(
      'components.adminLayout.superAdmin'
    );
  });
});
