// @vitest-environment jsdom
/**
 * Register 3327, on the REAL document history: the theme panel wired the way BuilderEditor wires it
 * (`replaceDocument` + `saveDraftNow` through `useBuilderDocument`). A preset click is one history step:
 * Undo takes it back, Redo brings it again, and the panel shows what the document says each time.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRef, useState } from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { getLook, type PageDefinition } from '@ebda/shared';

const apiGet = vi.fn();
const apiPut = vi.fn();
const apiPost = vi.fn();
vi.mock('../../../../../lib/api', () => ({
  apiGet: (...a: unknown[]) => apiGet(...a),
  apiPost: (...a: unknown[]) => apiPost(...a),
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
import { THEME_PRESETS, docWithThemePatch, presetPatch } from './theme-panel-model';
import { useBuilderDocument } from '../_lib/useBuilderDocument';
import { flushThenPublish, useCoalescedSave } from '../_lib/useCoalescedSave';
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard';
import { hasUnsavedChanges } from '@/hooks/unsaved-navigation';

const baseDoc = {
  schemaVersion: 1,
  pageKey: 'home',
  sectionGroups: { header: [], footer: [] },
  sections: [],
  siteSettings: {},
} as unknown as PageDefinition;

// `withLook` gives the panel the store's template and look, which the header settings need in order to show
function Harness({ withLook = false }: { withLook?: boolean }) {
  const b = useBuilderDocument('store-1');
  const [published, setPublished] = useState('');
  const theme = useCoalescedSave(b.saveDraftNow, 50);
  const panelFlush = useRef<() => void>(() => {});
  useUnsavedChangesGuard(b.dirty); // as BuilderEditor does
  if (!b.doc) return null;
  const doc = b.doc;
  return (
    <div>
      <button onClick={b.undo} disabled={!b.canUndo} data-testid="undo" />
      <button onClick={b.redo} disabled={!b.canRedo} data-testid="redo" />
      <button
        onClick={() => {
          panelFlush.current(); // the editor's own publish step
          void flushThenPublish(theme, b.publish).then(setPublished);
        }}
        data-testid="publish"
      />
      <output data-testid="published">{published}</output>
      <output data-testid="doc-theme">{JSON.stringify(doc.theme ?? {})}</output>
      <ThemeSettingsPanel
        panelFlush={panelFlush}
        {...(withLook ? { storeTemplate: 'qamar', look: getLook('qamar.atelier')! } : {})}
        theme={(doc.theme ?? undefined) as never}
        // wired exactly as BuilderEditor wires it: the same helper decides whether the document gets a new step
        onSave={patch => {
          const next = docWithThemePatch(b.doc!, patch);
          if (next) b.replaceDocument(next as PageDefinition);
          return theme.save();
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
  apiPost.mockResolvedValue({ data: { rev: 3 }, error: null });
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

  it('after a failed save and Undo, Save succeeds: the document equals the saved one, and no second step appears (#1524 finding 2)', async () => {
    render(<Harness />);
    await screen.findByTestId('undo');
    apiPut.mockResolvedValueOnce({ data: null, error: { code: 'NETWORK', message: 'offline' } });
    fireEvent.click(screen.getByTestId(`preset-${THEME_PRESETS[0]!.id}`));
    expect(await screen.findByText('error')).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByTestId('undo'))); // back to the saved document
    expect(themeInDoc()).toEqual({});

    apiPut.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'save' })); // the network is back
    expect(await screen.findByText('saved')).toBeTruthy();
    // nothing to write, and none of it an error: the panel does not offer a retry that cannot work
    expect(screen.queryByText('error')).toBeNull();
    // the retry added no history step: the document is still at the start, Redo still brings the choice back
    expect((screen.getByTestId('undo') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('redo') as HTMLButtonElement).disabled).toBe(false);
  });

  it('Publish works after a failed save and Undo', async () => {
    render(<Harness />);
    await screen.findByTestId('undo');
    apiPut.mockResolvedValueOnce({ data: null, error: { code: 'NETWORK', message: 'offline' } });
    fireEvent.click(screen.getByTestId(`preset-${THEME_PRESETS[0]!.id}`));
    expect(await screen.findByText('error')).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByTestId('undo')));
    fireEvent.click(screen.getByTestId('publish'));
    await waitFor(() => expect(screen.getByTestId('published').textContent).toBe('ok'));
    expect(apiPost).toHaveBeenCalledTimes(1);
  });

  it('Publish right after the last choice: the choice is written first, then published, nothing is lost', async () => {
    render(<Harness />);
    await screen.findByTestId('undo');
    const order: string[] = [];
    apiPut.mockImplementation(async (_u: string, body: { definition: { theme: object } }) => {
      order.push(`put:${JSON.stringify(body.definition.theme)}`);
      return { data: { rev: 2, warnings: [] }, error: null };
    });
    apiPost.mockImplementation(async () => {
      order.push('publish');
      return { data: { rev: 3 }, error: null };
    });
    fireEvent.click(screen.getByTestId(`preset-${THEME_PRESETS[0]!.id}`));
    fireEvent.click(screen.getByTestId('feel-fontFamily-serif'));
    fireEvent.click(screen.getByTestId('publish')); // inside the quiet moment
    await waitFor(() => expect(screen.getByTestId('published').textContent).toBe('ok'));
    expect(order).toHaveLength(2);
    expect(order[0]).toContain('"fontFamily":"serif"'); // the LAST choice reached the server...
    expect(order[0]).toContain(Object.values(presetPatch(THEME_PRESETS[0]!))[0] as string);
    expect(order[1]).toBe('publish'); // ...before the publish
  });

  // 3751: Safari and Firefox do not move focus to a clicked button, so nothing blurs before Publish.
  it('Publish right after a list pick, with no blur: the pick is written first, then published', async () => {
    render(<Harness withLook />);
    await screen.findByTestId('undo');
    const order: string[] = [];
    apiPut.mockImplementation(async (_u: string, body: { definition: { theme: object } }) => {
      order.push(`put:${JSON.stringify(body.definition.theme)}`);
      return { data: { rev: 2, warnings: [] }, error: null };
    });
    apiPost.mockImplementation(async () => {
      order.push('publish');
      return { data: { rev: 3 }, error: null };
    });
    const select = document.querySelector(
      '[data-setting-id="builder.header-logo"] select'
    ) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'centre' } });
    fireEvent.click(screen.getByTestId('publish'));
    await waitFor(() => expect(screen.getByTestId('published').textContent).toBe('ok'));
    expect(order).toEqual([expect.stringContaining('"headerLogoPlacement":"centre"'), 'publish']);
  });

  // The harness cannot prove the EDITOR's Publish flushes (it would pass with the flush removed from the editor), so the
  // editor's own publish step is read: it must go through the same `flushThenPublish` the test above runs.
  it("BuilderEditor's publish goes through flushThenPublish and never calls b.publish() itself", () => {
    const src = readFileSync(join(__dirname, 'BuilderEditor.tsx'), 'utf8');
    const start = src.indexOf('const publish = async () => {');
    expect(start).toBeGreaterThan(-1);
    const body = src.slice(start, src.indexOf('\n  };', start));
    expect(body).toContain('flushThenPublish(theme, b.publish)');
    expect(body.indexOf('themePanelFlush.current()')).toBeGreaterThan(-1);
    expect(body.indexOf('themePanelFlush.current()')).toBeLessThan(
      body.indexOf('flushThenPublish')
    );
    expect(body).not.toMatch(/\bb\.publish\(\)/);
  });

  // 3751: the editor remounts on a page switch and tears its saver down before the panel's, so it must flush first
  it("BuilderEditor's page switch flushes the panel and the saver", () => {
    const src = readFileSync(join(__dirname, 'BuilderEditor.tsx'), 'utf8');
    const start = src.indexOf('const switchPage = useCallback');
    const body = src.slice(start, src.indexOf('onPageChange?.(next)', start));
    expect(body.indexOf('themePanelFlush.current()')).toBeGreaterThan(-1);
    expect(body.indexOf('themePanelFlush.current()')).toBeLessThan(body.indexOf('theme.flush()'));
  });

  it('while a choice waits for its write the page warns on leaving; after the write it does not', async () => {
    render(<Harness />);
    await screen.findByTestId('undo');
    expect(hasUnsavedChanges()).toBe(false);
    fireEvent.click(screen.getByTestId('feel-fontFamily-serif'));
    expect(hasUnsavedChanges()).toBe(true); // the document is ahead of the server: leave prompt / tab-close prompt
    await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(hasUnsavedChanges()).toBe(false));
  });

  it('several quick choices are one draft write, and the last one wins (#1524 finding 6)', async () => {
    render(<Harness />);
    await screen.findByTestId('undo');
    fireEvent.click(screen.getByTestId(`preset-${THEME_PRESETS[0]!.id}`));
    fireEvent.click(screen.getByTestId(`preset-${THEME_PRESETS[1]!.id}`));
    fireEvent.click(screen.getByTestId('feel-fontFamily-serif'));
    await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1));
    await act(async () => {
      await new Promise(r => setTimeout(r, 200));
    });
    expect(apiPut).toHaveBeenCalledTimes(1);
    const sent = (apiPut.mock.calls[0]![1] as { definition: { theme: Record<string, unknown> } })
      .definition.theme;
    expect(sent).toMatchObject({ ...presetPatch(THEME_PRESETS[1]!), fontFamily: 'serif' });
    // each choice is still its own Undo step
    await act(async () => fireEvent.click(screen.getByTestId('undo')));
    expect(themeInDoc()).toMatchObject(presetPatch(THEME_PRESETS[1]!));
    expect(themeInDoc().fontFamily).toBeUndefined();
  });

  it('a click that changes nothing adds no Undo step (#1524 finding 2 note)', async () => {
    render(<Harness />);
    await screen.findByTestId('undo');
    const preset = THEME_PRESETS[0]!;
    fireEvent.click(screen.getByTestId(`preset-${preset.id}`));
    await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1)); // the draft write after the quiet moment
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
