// @vitest-environment jsdom
/**
 * G3 point 2: "Slide > Image description, fast typing: a letter arrives, then the field goes back one
 * step before the next key." The real hook (`useBuilderDocument`: history, autosave queue) and the real
 * panel are wired the way BuilderEditor wires them; every keystroke reads the value the field shows NOW
 * (as a browser does), and saves land between keystrokes. Latin and Arabic.
 *
 * NOT reproduced (G3 point 2): the field keeps every letter, so nothing was changed in the editor for it.
 * This test stays as the guard that would catch the fault if it ever shows in this wiring.
 */
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { layoutToDefinition, resolveLayoutSettings, type PageDefinition } from '@ebda/shared';

vi.mock('next-intl', () => {
  const t = Object.assign((key: string) => key, { has: () => true });
  return { useTranslations: () => t, useLocale: () => 'en' };
});

const base = layoutToDefinition(resolveLayoutSettings({}, 'qamar'));
const heroId = base.sections.find(n => n.type === 'hero')!.id;
const doc: PageDefinition = {
  ...base,
  sections: base.sections.map(n =>
    n.id === heroId ? { ...n, blocks: [{ id: 'slide-1', type: 'slide', settings: {} }] } : n
  ),
};

const apiGet = vi.fn();
const apiPut = vi.fn();
vi.mock('../../../../../lib/api', () => ({
  apiGet: (...a: unknown[]) => apiGet(...a),
  apiPut: (...a: unknown[]) => apiPut(...a),
  apiPost: vi.fn(),
}));

import { useBuilderDocument } from '../_lib/useBuilderDocument';
import { SettingsPanel } from './SettingsPanel';

function Harness() {
  const b = useBuilderDocument('s1');
  const [, setCanvasNoise] = useState(0);
  if (!b.doc) return null;
  return (
    <>
      <button type="button" data-testid="noise" onClick={() => setCanvasNoise(n => n + 1)} />
      <SettingsPanel
        storeId="s1"
        doc={b.doc}
        selection={{ sectionId: heroId, blockId: 'slide-1' }}
        viewport="desktop"
        theme={undefined}
        errors={b.errors}
        dispatch={(a, k) => void b.dispatch(a, k)}
      />
    </>
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function typeFast(text: string) {
  render(<Harness />);
  const field = (await screen.findByTestId('field-alt')) as HTMLInputElement;
  let expected = '';
  for (const [i, ch] of Array.from(text).entries()) {
    expected += ch;
    // a keystroke: the browser appends to what the field shows now
    fireEvent.change(field, { target: { value: field.value + ch } });
    if (i % 3 === 2) {
      // a re-render from outside (the preview frame) and the autosave answering between keys
      fireEvent.click(screen.getByTestId('noise'));
      await act(async () => {
        await new Promise(r => setTimeout(r, 0));
      });
    }
    expect(field.value, `after "${expected}"`).toBe(expected);
  }
  // the document itself holds the whole text, not a step before
  await waitFor(() => expect(apiPut).toHaveBeenCalled(), { timeout: 3000 });
  await waitFor(() => {
    const sent = apiPut.mock.calls.at(-1)![1].definition as PageDefinition;
    const slide = sent.sections.find(n => n.id === heroId)!.blocks![0];
    expect(slide.settings.alt).toBe(text);
  });
}

describe('Slide > Image description keeps every typed letter', () => {
  it('Latin, fast, with saves and re-renders between keys', async () => {
    apiGet.mockResolvedValue({
      data: { rev: 1, definition: doc, source: 'draft', draftRev: 1, publishedRev: null },
      error: null,
    });
    apiPut.mockImplementation(async () => ({ data: { rev: 2, warnings: [] }, error: null }));
    await typeFast('a red kettle on the table');
  });
  it('Arabic, the same', async () => {
    apiGet.mockResolvedValue({
      data: { rev: 1, definition: doc, source: 'draft', draftRev: 1, publishedRev: null },
      error: null,
    });
    apiPut.mockImplementation(async () => ({ data: { rev: 2, warnings: [] }, error: null }));
    await typeFast('غلاية حمرا على الترابيزة');
  });
});

describe('slow typing across the autosave tick', () => {
  it('keeps every letter when the 1.2 s autosave fires and answers mid-word', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    try {
      apiGet.mockResolvedValue({
        data: { rev: 1, definition: doc, source: 'draft', draftRev: 1, publishedRev: null },
        error: null,
      });
      apiPut.mockImplementation(
        () =>
          new Promise(r => setTimeout(() => r({ data: { rev: 2, warnings: [] }, error: null }), 80))
      );
      render(<Harness />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
      const field = screen.getByTestId('field-alt') as HTMLInputElement;
      const text = 'Grey ring on soft grey velvet cushion with studio light';
      let expected = '';
      for (const ch of Array.from(text)) {
        expected += ch;
        fireEvent.change(field, { target: { value: field.value + ch } });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(40);
        });
        expect(field.value, `after "${expected}"`).toBe(expected);
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
