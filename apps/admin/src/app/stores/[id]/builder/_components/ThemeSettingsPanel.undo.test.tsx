// @vitest-environment jsdom
/**
 * Register 3327, on the REAL document history: the theme panel wired the way BuilderEditor wires it
 * (`replaceDocument` + `saveDraftNow` through `useBuilderDocument`). A preset click is one history step:
 * Undo takes it back, Redo brings it again, and the panel shows what the document says each time.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { PageDefinition } from '@ebda/shared';

const apiGet = vi.fn();
const apiPut = vi.fn();
vi.mock('../../../../../lib/api', () => ({
  apiGet: (...a: unknown[]) => apiGet(...a),
  apiPost: vi.fn(),
  apiPut: (...a: unknown[]) => apiPut(...a),
  apiFetch: vi.fn(),
  localizedApiMessage: (_c: unknown, m: string) => m,
}));
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('@/i18n/useT', () => ({
  useT: () => Object.assign((key: string) => key, { has: () => true }),
}));
vi.mock('../../../../../components/SmartPaletteModal', () => ({ SmartPaletteModal: () => null }));

import { ThemeSettingsPanel } from './ThemeSettingsPanel';
import { THEME_PRESETS, presetPatch } from './theme-panel-model';
import { useBuilderDocument } from '../_lib/useBuilderDocument';

const baseDoc = {
  schemaVersion: 1,
  pageKey: 'home',
  sectionGroups: { header: [], footer: [] },
  sections: [],
  siteSettings: {},
} as unknown as PageDefinition;

function Harness() {
  const b = useBuilderDocument('store-1');
  if (!b.doc) return null;
  const doc = b.doc;
  return (
    <div>
      <button onClick={b.undo} disabled={!b.canUndo} data-testid="undo" />
      <button onClick={b.redo} disabled={!b.canRedo} data-testid="redo" />
      <output data-testid="doc-theme">{JSON.stringify(doc.theme ?? {})}</output>
      <ThemeSettingsPanel
        theme={(doc.theme ?? undefined) as never}
        onSave={patch => {
          b.replaceDocument({ ...doc, theme: { ...doc.theme, ...patch } } as PageDefinition);
          return b.saveDraftNow();
        }}
      />
    </div>
  );
}

beforeEach(() => {
  apiGet.mockResolvedValue({
    data: { rev: 1, definition: baseDoc, source: 'draft', draftRev: 1, publishedRev: null },
    error: null,
  });
  apiPut.mockResolvedValue({ data: { rev: 2, warnings: [] }, error: null });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const themeInDoc = () =>
  JSON.parse(screen.getByTestId('doc-theme').textContent ?? '{}') as Record<string, unknown>;

describe('a preset click on the real document history', () => {
  it('is one step: Undo takes it back, Redo brings it again', async () => {
    render(<Harness />);
    await screen.findByTestId('undo');
    expect((screen.getByTestId('undo') as HTMLButtonElement).disabled).toBe(true);

    const preset = THEME_PRESETS[0]!;
    fireEvent.click(screen.getByTestId(`preset-${preset.id}`));
    await waitFor(() => expect(themeInDoc()).toMatchObject(presetPatch(preset)));
    expect((screen.getByTestId('undo') as HTMLButtonElement).disabled).toBe(false);

    await act(async () => fireEvent.click(screen.getByTestId('undo')));
    expect(themeInDoc()).toEqual({}); // one Undo takes ALL three colours back
    expect((screen.getByTestId('undo') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('redo') as HTMLButtonElement).disabled).toBe(false);

    await act(async () => fireEvent.click(screen.getByTestId('redo')));
    expect(themeInDoc()).toMatchObject(presetPatch(preset));
  });

  it('a failed save and then Undo: the undone choice never comes back with the next click (#1524 finding 1)', async () => {
    render(<Harness />);
    await screen.findByTestId('undo');
    apiPut.mockResolvedValueOnce({ data: null, error: { code: 'NETWORK', message: 'offline' } });

    const preset = THEME_PRESETS[0]!;
    fireEvent.click(screen.getByTestId(`preset-${preset.id}`));
    expect(await screen.findByText('error')).toBeTruthy();
    expect(themeInDoc()).toMatchObject(presetPatch(preset)); // the choice is in the document

    await act(async () => fireEvent.click(screen.getByTestId('undo')));
    expect(themeInDoc()).toEqual({});
    expect(screen.getByTestId(`preset-${preset.id}`).getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(screen.getByTestId('feel-fontFamily-serif'));
    await waitFor(() => expect(themeInDoc()).toMatchObject({ fontFamily: 'serif' }));
    expect(themeInDoc()).toEqual({ fontFamily: 'serif' }); // the preset is NOT re-applied
  });

  it('a click that changes nothing adds no Undo step (#1524 finding 2 note)', async () => {
    render(<Harness />);
    await screen.findByTestId('undo');
    const preset = THEME_PRESETS[0]!;
    fireEvent.click(screen.getByTestId(`preset-${preset.id}`));
    await waitFor(() => expect(themeInDoc()).toMatchObject(presetPatch(preset)));
    const puts = apiPut.mock.calls.length;
    fireEvent.click(screen.getByTestId(`preset-${preset.id}`)); // already the active one
    fireEvent.click(screen.getByTestId('feel-fontFamily-default')); // already the shown one
    await act(async () => {});
    expect(apiPut.mock.calls.length).toBe(puts);
    await act(async () => fireEvent.click(screen.getByTestId('undo')));
    expect(themeInDoc()).toEqual({}); // ONE Undo is back to the start
    expect((screen.getByTestId('undo') as HTMLButtonElement).disabled).toBe(true);
  });
});
