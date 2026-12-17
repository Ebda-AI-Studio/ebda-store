// @vitest-environment jsdom
/**
 * COST-LIMITS-1216 review fix: the admin keeps the SERVER's file name and shows a visible AR + EN notice when an export is partial. Before, the
 * admin set its own fixed `a.download` and never read the headers, so a capped product export looked complete.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';

vi.mock('../../apps/admin/src/i18n/useT', () => ({
  useT: () => (k: string, v?: Record<string, unknown>) => (v ? `${k}:${JSON.stringify(v)}` : k),
}));
vi.mock('@ebda/ui', () => ({
  Input: (p: Record<string, unknown>) => <input {...(p as object)} />,
  Label: (p: Record<string, unknown>) => <label {...(p as object)} />,
}));
vi.mock('../../apps/admin/src/components/ui/Button', () => ({
  Button: (p: { children?: React.ReactNode }) => <button>{p.children}</button>,
}));
vi.mock('../../apps/admin/src/components/ui/tokens', () => ({ FIELD_CLASSES: '' }));

import {
  exportFilenameOf,
  exportTruncatedAt,
  saveExportResponse,
} from '../../apps/admin/src/lib/export-download';
import { BulkExportPanel } from '../../apps/admin/src/app/stores/[id]/bulk/_components/BulkExportPanel';

const res = (headers: Record<string, string>, body = 'x') =>
  new Response(body, { headers: new Headers(headers) });

afterEach(cleanup);

describe('export download helper', () => {
  it('reads the server file name from Content-Disposition, falling back when there is none', () => {
    const named = res({
      'content-disposition': 'attachment; filename="products-s1-2026-12-17-first-10000-rows.xlsx"',
    });
    expect(exportFilenameOf(named, 'fallback.xlsx')).toBe(
      'products-s1-2026-12-17-first-10000-rows.xlsx'
    );
    expect(exportFilenameOf(res({}), 'fallback.xlsx')).toBe('fallback.xlsx');
    expect(
      exportFilenameOf(res({ 'content-disposition': 'attachment; filename=a_b.csv' }), 'f.csv')
    ).toBe('a_b.csv');
  });

  it('knows a partial file from its headers', () => {
    expect(
      exportTruncatedAt(res({ 'x-export-truncated': 'true', 'x-export-row-limit': '10000' }))
    ).toBe(10000);
    expect(exportTruncatedAt(res({}))).toBeNull();
  });

  it('saves under the server name (not a fixed one) and reports the truncation', async () => {
    const saved: string[] = [];
    (window.URL as unknown as { createObjectURL: () => string }).createObjectURL = () => 'blob:x';
    (window.URL as unknown as { revokeObjectURL: () => void }).revokeObjectURL = () => undefined;
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      saved.push(this.download);
    });
    const out = await saveExportResponse(
      res({
        'content-disposition': 'attachment; filename="newsletter-s1-d-first-50000-rows.xlsx"',
        'x-export-truncated': 'true',
        'x-export-row-limit': '50000',
      }),
      'newsletter-s1-d.xlsx'
    );
    expect(saved).toEqual(['newsletter-s1-d-first-50000-rows.xlsx']);
    expect(out).toEqual({ filename: 'newsletter-s1-d-first-50000-rows.xlsx', truncatedAt: 50000 });
    click.mockRestore();
  });
});

describe('the notice', () => {
  const props = { isExporting: false, onExport: vi.fn(), onExportXlsx: vi.fn() };
  it('shows when the export was partial, with the limit', () => {
    render(<BulkExportPanel {...props} truncatedAt={10000} />);
    expect(screen.getByTestId('export-truncated-notice').textContent).toContain('truncatedNotice');
  });
  it('is absent for a complete export', () => {
    render(<BulkExportPanel {...props} truncatedAt={null} />);
    expect(screen.queryByTestId('export-truncated-notice')).toBeNull();
  });
});

describe('wiring and copy', () => {
  const read = (p: string) => readFileSync(p, 'utf8');
  it('products and newsletter xlsx downloads go through the helper, with no fixed download name left', () => {
    const hook = read('apps/admin/src/app/stores/[id]/bulk/_hooks/useBulkOperations.ts');
    const news = read('apps/admin/src/app/stores/[id]/newsletter/page.tsx');
    expect(hook).toContain('saveExportResponse');
    expect(hook).not.toMatch(/a\.download = `products/);
    expect(news).toContain('saveExportResponse');
    expect(news).not.toMatch(/a\.download = `newsletter/);
    expect(news).toContain('export-truncated-notice');
  });
  it('the notice exists in Arabic and English for both pages', () => {
    const en = JSON.parse(read('apps/admin/src/i18n/messages/en.json'));
    const ar = JSON.parse(read('apps/admin/src/i18n/messages/ar.json'));
    for (const m of [en, ar]) {
      expect(m.bulk.export.truncatedNotice).toContain('{limit}');
      expect(m.newsletter.page.exportTruncated).toContain('{limit}');
    }
    expect(ar.bulk.export.truncatedNotice).not.toBe(en.bulk.export.truncatedNotice);
  });
});
