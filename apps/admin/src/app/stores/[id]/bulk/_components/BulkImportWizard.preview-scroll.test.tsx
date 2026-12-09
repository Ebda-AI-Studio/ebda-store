// @vitest-environment jsdom
/**
 * After "Preview" the review comes into view, and the upload line counts products and sizes apart.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('@/i18n/useT', () => ({
  useT: () => (k: string, v?: Record<string, unknown>) => (v ? `${k}|${JSON.stringify(v)}` : k),
}));
vi.mock('./BulkImportPreview', () => ({
  BulkImportPreview: () => <div data-testid="review">review</div>,
}));
vi.mock('./BulkImportResults', () => ({ BulkImportResults: () => null }));

import { BulkImportWizard } from './BulkImportWizard';

const base = {
  isImporting: false,
  importResult: null,
  importProgress: null,
  isPreviewing: false,
  previewError: null,
  onPreview: vi.fn(),
  onClearPreview: vi.fn(),
  onDownloadTemplate: vi.fn(),
  onImport: vi.fn(),
  onClearResult: vi.fn(),
  onViewProducts: vi.fn(),
};
const PREVIEW = { total: 1, valid: 1, invalid: 0, rows: [], errors: [] } as never;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('import wizard', () => {
  it('scrolls the review into view when it appears', () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const { rerender } = render(<BulkImportWizard {...base} preview={null} />);
    expect(scroll).not.toHaveBeenCalled();
    rerender(<BulkImportWizard {...base} preview={PREVIEW} />);
    expect(screen.getByTestId('review')).toBeTruthy();
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it('says products and sizes apart for a file with sizes', async () => {
    const { container } = render(<BulkImportWizard {...base} preview={null} />);
    const csv = ['sku,name,price,parentSku', 'A,One,5,', 'A-S,,5,A', 'A-M,,5,A'].join('\n');
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [new File([csv], 'p.csv', { type: 'text/csv' })] },
    });
    await waitFor(() =>
      expect(screen.getByText('csvReadyWithSizes|{"products":1,"variants":2}')).toBeTruthy()
    );
  });
});
