/**
 * Found 2026-12-07/08: the Arabic shopper account page showed its side menu in English (Dashboard, Orders, Addresses,
 * Loyalty Rewards, Settings, Sign Out) and the settings page said "Profile updated successfully!" in English.
 * Every menu entry needs its Arabic name, and the sign-out button and the saved-banners go through t().
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const dir = join(__dirname, '..', '..', 'apps', 'web', 'src', 'app', 'account');
const layout = readFileSync(join(dir, 'layout.tsx'), 'utf8');
const settings = readFileSync(join(dir, 'settings', 'SettingsClient.tsx'), 'utf8');

describe('shopper account menu and banners speak Arabic', () => {
  it('every menu entry has an Arabic name', () => {
    const nav = layout.slice(layout.indexOf('const accountNav'), layout.indexOf('export default'));
    const names = [...nav.matchAll(/^\s{4}name: '/gm)].length;
    const namesAr = [...nav.matchAll(/^\s{4}nameAr: '[^']*[؀-ۿ][^']*'/gm)].length;
    expect(names).toBeGreaterThanOrEqual(7);
    expect(namesAr).toBe(names);
  });

  it('the sign-out button is translated', () => {
    expect(layout).not.toMatch(/^\s*Sign Out\s*$/m);
    expect(layout).toMatch(/t\('Sign Out', '[^']*[؀-ۿ]/);
  });

  it('the profile and password saved banners are translated', () => {
    expect(settings).toMatch(/t\('Profile updated successfully!', '[^']*[؀-ۿ]/);
    expect(settings).toMatch(/t\('Password updated successfully!', '[^']*[؀-ۿ]/);
    expect(settings).not.toMatch(/text: '(Profile|Password) updated successfully!'/);
  });
});
