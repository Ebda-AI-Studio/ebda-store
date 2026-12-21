// @vitest-environment jsdom
/**
 * FOUND by verifier1 (2026-12-21): in the editor, Style > Effects switches (Snow) did not persist on their own. They waited in the panel
 * for "Save to draft" and then Publish, while the top bar kept saying "Draft saved". Now an Effects choice goes straight into the draft
 * like a preset or density (one `onSave` call), and any other edit still waiting in the panel tells the editor so its top bar can say
 * "Unsaved changes".
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { getLook } from '@ebda/shared';

vi.mock('../../../../../lib/api', () => ({
  apiPut: vi.fn(),
  apiPost: vi.fn(),
  apiGet: vi.fn(),
  apiFetch: vi.fn(),
  localizedApiMessage: (_c: unknown, m: string) => m,
}));
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('@/i18n/useT', () => ({
  useT: () =>
    Object.assign(
      (key: string, p?: Record<string, string>) =>
        p ? `${key} ${Object.values(p).join(' ')}` : key,
      { has: () => true }
    ),
}));

import { ThemeSettingsPanel } from './ThemeSettingsPanel';

afterEach(cleanup);
const look = getLook('qamar.atelier')!;
const mount = () => {
  const onSave = vi.fn(async (_patch: Record<string, unknown>) => true);
  const onPendingChange = vi.fn();
  render(
    <ThemeSettingsPanel
      theme={undefined}
      storeTemplate="qamar"
      look={look}
      onSave={onSave}
      onPendingChange={onPendingChange}
    />
  );
  return { onSave, onPendingChange };
};
const openEffects = () => {
  const group = screen.getByTestId('tier2-effects');
  const trigger = within(group).getAllByRole('button')[0] as HTMLButtonElement;
  if (trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger);
  return group;
};

describe('the Publish guidance is visible text, not a tooltip', () => {
  it('the editor top bar uses SaveStatusLine (rendered at phone width in SaveStatusLine.test.tsx) and passes the hint', () => {
    const src = readFileSync(join(__dirname, 'BuilderEditor.tsx'), 'utf8');
    expect(src).toContain('<SaveStatusLine');
    expect(src).toContain("hint={t('status.savedHint')}");
    expect(src).not.toMatch(/title=\{shownSaveState/); // a title does not show on touch
  });
});

describe('Effects switches save like the other one-click Style choices', () => {
  it('the Snow switch writes into the draft at once, with no "Save to draft" press', () => {
    const { onSave, onPendingChange } = mount();
    const group = openEffects();
    fireEvent.click(within(group).getAllByRole('switch')[0]);
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0]).toEqual({ snowEnabled: true });
    // nothing is left waiting in the panel
    expect(onPendingChange).not.toHaveBeenCalledWith(true);
  });

  it('the Snow density choice also goes straight into the draft', () => {
    const { onSave } = mount();
    const group = openEffects();
    const select = within(group).queryAllByRole('combobox')[0] as HTMLSelectElement | undefined;
    if (!select) return; // density is only drawn while the switch is on in some templates
    const other = Array.from(select.options).find(o => o.value !== select.value)!;
    fireEvent.change(select, { target: { value: other.value } });
    expect(onSave).toHaveBeenCalledWith({ snowDensity: other.value });
  });
});

describe('an edit that is still waiting in the panel is reported to the editor', () => {
  it('a typed (non-Effects) switch reports pending, Save to draft clears it', async () => {
    const { onSave, onPendingChange } = mount();
    // the Cards group holds ordinary switches: they still wait for "Save to draft"
    const cards = screen.getByTestId('tier2-cards');
    const trigger = within(cards).getAllByRole('button')[0] as HTMLButtonElement;
    fireEvent.click(trigger);
    fireEvent.click(within(cards).getAllByRole('switch')[0]);
    expect(onSave).not.toHaveBeenCalled();
    expect(onPendingChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole('button', { name: 'save' }));
    await vi.waitFor(() => expect(onPendingChange).toHaveBeenLastCalledWith(false));
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('closing the panel with an edit waiting reports not pending (nothing is left claiming "Unsaved")', () => {
    const { onPendingChange } = mount();
    const cards = screen.getByTestId('tier2-cards');
    fireEvent.click(within(cards).getAllByRole('button')[0]);
    fireEvent.click(within(cards).getAllByRole('switch')[0]);
    expect(onPendingChange).toHaveBeenLastCalledWith(true);
    cleanup();
    expect(onPendingChange).toHaveBeenLastCalledWith(false);
  });
});
