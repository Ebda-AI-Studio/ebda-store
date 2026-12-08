// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';

vi.mock('next-intl', () => {
  const t = Object.assign(
    (key: string, v?: Record<string, unknown>) => (v ? `${key}:${JSON.stringify(v)}` : key),
    { has: () => true }
  );
  return { useTranslations: () => t, useLocale: () => 'ar' };
});

import { RecentChanges } from './RecentChanges';
import type { PreviewCardData, RecentChange, UndoData } from '../../lib/assistant';

afterEach(cleanup);

const H = 3_600_000;
const NOW = 1_800_000_000_000;
const change = (over: Partial<RecentChange> = {}): RecentChange => ({
  appliedId: 'a1',
  appliedAt: NOW - 2 * H,
  undoUntil: NOW - 2 * H + 24 * H,
  summary: { ar: 'هعدّل السعر.', en: 'Update the price.' },
  rows: [{ label: { ar: 'السعر', en: 'Price' }, before: '600 EGP', after: '650 EGP' }],
  ...over,
});
type Res = Promise<{ data?: UndoData | null; error?: { code: string } | null }>;
const unused = vi.fn();
const mount = (
  items: RecentChange[],
  o: { undo?: (id: string) => Res; defaultOpen?: boolean } = {}
) =>
  render(
    <RecentChanges
      items={items}
      now={NOW}
      grants={{}}
      onUndo={o.undo ?? (async () => ({ data: { status: 'undone' } }))}
      onConfirm={unused as never}
      onReject={unused as never}
      onApply={unused as never}
      onChanged={() => undefined}
      defaultOpen={o.defaultOpen ?? true}
    />
  );

describe('RecentChanges (the assistant panel, survives a reload)', () => {
  it('shows what changed (old and new value), when, the time left and an Undo button', () => {
    mount([change()]);
    const item = screen.getByTestId('recent-change');
    expect(within(item).getByText('هعدّل السعر.')).toBeTruthy();
    expect(within(item).getByText('600 EGP')).toBeTruthy();
    expect(within(item).getByText('650 EGP')).toBeTruthy();
    expect(within(item).getByText(/recent\.left:\{"hours":22\}/)).toBeTruthy();
    expect(within(item).getByRole('button', { name: 'recent.undo' })).toBeTruthy();
  });
  it('Undo calls the server for that change and says it was put back; the button goes', async () => {
    const undo = vi.fn(async () => ({ data: { status: 'undone' } as UndoData }));
    mount([change()], { undo });
    fireEvent.click(screen.getByRole('button', { name: 'recent.undo' }));
    await waitFor(() => expect(undo).toHaveBeenCalledWith('a1'));
    await screen.findByText('card.undone');
    expect(screen.queryByRole('button', { name: 'recent.undo' })).toBeNull();
  });
  it('a change without an undo (undoUntil 0) has no button and says so', () => {
    mount([change({ undoUntil: 0 })]);
    expect(screen.queryByRole('button', { name: 'recent.undo' })).toBeNull();
    expect(screen.getByText('recent.noUndo')).toBeTruthy();
  });
  it('an undo window that has ended has no button', () => {
    mount([change({ undoUntil: NOW - 1 })]);
    expect(screen.queryByRole('button', { name: 'recent.undo' })).toBeNull();
  });
  it('edited by hand since: the new situation is shown as a card, nothing is claimed as undone', async () => {
    const card: PreviewCardData = {
      previewId: 'p9',
      summary: { ar: 'السعر اتغيّر. ده الجديد.', en: 'The price changed.' },
      rows: [{ label: { ar: 'السعر', en: 'Price' }, before: '700 EGP', after: '600 EGP' }],
      policy: 'preview',
      reasons: [],
      undo: 'reversible',
    };
    mount([change()], { undo: async () => ({ data: { status: 'stale', card } }) });
    fireEvent.click(screen.getByRole('button', { name: 'recent.undo' }));
    await screen.findByText('السعر اتغيّر. ده الجديد.');
    expect(screen.getByText('700 EGP')).toBeTruthy();
    expect(screen.queryByText('card.undone')).toBeNull();
  });
  it('a failed undo says nothing was changed and keeps the button', async () => {
    mount([change()], { undo: async () => ({ error: { code: 'X' } }) });
    fireEvent.click(screen.getByRole('button', { name: 'recent.undo' }));
    await screen.findByRole('alert');
    expect(screen.getByRole('button', { name: 'recent.undo' })).toBeTruthy();
  });
  it('names the product with its photo, price now and variant; a photo that is not https is never loaded', () => {
    const subject = (photo: string) => ({
      label: { ar: 'المنتج', en: 'Product' },
      before: null,
      after: {
        kind: 'product',
        id: 'p1',
        name: 'Plain ring',
        nameAr: 'خاتم سادة',
        photo,
        price: '600 EGP',
        variant: { title: 'مقاس 7', price: '600 EGP' },
      },
    });
    const { container, rerender } = mount([
      change({ rows: [subject('https://cdn.example/r.jpg')] }),
    ]);
    expect(screen.getByText('خاتم سادة')).toBeTruthy();
    // the price on the product row was read BEFORE the change: the recent list never calls it "now" (the row's before/after says the rest)
    expect(screen.queryByText(/card\.priceNow/)).toBeNull();
    expect(screen.queryByText(/·\s*600 EGP/)).toBeNull();
    expect(screen.getByText(/card\.variant:\{"title":"مقاس 7"\}/)).toBeTruthy();
    expect(container.querySelector('img')?.getAttribute('src')).toBe('https://cdn.example/r.jpg');
    rerender(
      <RecentChanges
        items={[change({ rows: [subject('javascript:alert(1)')] })]}
        now={NOW}
        grants={{}}
        onUndo={unused as never}
        onConfirm={unused as never}
        onReject={unused as never}
        onApply={unused as never}
        onChanged={() => undefined}
        defaultOpen
      />
    );
    expect(container.querySelector('img')).toBeNull();
  });
  it('shows nothing when there is nothing to show; the Undo target is at least 44 px', () => {
    const { container } = mount([]);
    expect(container.firstChild).toBeNull();
    cleanup();
    mount([change()]);
    expect(screen.getByRole('button', { name: 'recent.undo' }).className).toContain('h-11');
    expect(screen.getByRole('button', { name: /recent\.title/ }).className).toContain('h-11');
  });
  it('has no accessibility violations (open and closed)', async () => {
    const { container } = mount([change()]);
    expect((await axe.run(container)).violations).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: /recent\.title/ }));
    expect((await axe.run(container)).violations).toEqual([]);
  });
});
