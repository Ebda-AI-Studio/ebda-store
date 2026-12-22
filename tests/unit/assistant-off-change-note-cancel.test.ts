/**
 * The off-change note for a cancel request, with EVERY change tool in the list, as the route passes them (register row 3673).
 * With only order_cancel in the list the test passed while live said «Backorders»: backorder_cancel matches the same words, and
 * the engine broke the tie by name until foundation v0.4.23 (fdn#386).
 */
import { describe, expect, it, vi } from 'vitest';
import type { Segment } from '@ebda/shared/smart-layer';

vi.mock('@api/lib/repo-factory', () => ({
  storeDb: vi.fn(),
  storeSmartLayer: vi.fn(),
  storeRepo: vi.fn(),
}));
vi.mock('@api/cf/bindings', () => ({ cfBindings: () => undefined }));
vi.mock('@api/lib/search/embedding-provider', () => ({ getEmbeddingProvider: () => null }));

import { fillCancelChip } from '@api/smart-layer/cancel-chip';
import { withOffChangeNote } from '@api/smart-layer/off-change-note';
import { loadStoreRegistry, storeRegistry } from '@api/smart-layer/registry';
import { tidyDanglingLeadIn } from '@api/smart-layer/tidy-segments';
import { changeTools } from '@api/smart-layer/tools/change-tools';

await loadStoreRegistry();

const note = (text: string) =>
  withOffChangeNote(
    { status: 'answered', segments: [] as Segment[], previews: [] as unknown[] },
    text,
    'en',
    changeTools(),
    () => false,
    storeRegistry()
  );

describe('a cancel request with the change tools off', () => {
  it.each(['cancel order 1042', 'Cancel order ORD-TQ3U6B-VPCME'])(
    '«%s» names the cancel screen, never Backorders',
    text => {
      const caps = note(text).segments.filter(
        (s): s is Extract<Segment, { kind: 'cap' }> => s.kind === 'cap'
      );
      expect(caps.map(c => c.capabilityId)).toEqual(['order.cancel']);
    }
  );

  it('with no order resolved, the chip and its lead-in go and «nothing was changed» stays', () => {
    const shown = tidyDanglingLeadIn(fillCancelChip(note('cancel order 1042').segments, undefined));
    expect(shown.map(s => s.kind)).toEqual(['text']);
    expect((shown[0] as { text: string }).text).toBe(
      'I cannot make this change from the chat, and nothing was changed.'
    );
  });
});
