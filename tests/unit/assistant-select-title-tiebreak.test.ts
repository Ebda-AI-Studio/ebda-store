/**
 * Row 3673: of two tools with the same score, the one whose screen TITLE carries the asked words comes first. «Cancel order X» used to offer
 * «Backorders» before «Cancel an order» because equal scores fell back to the tool name in alphabetical order.
 */
import { describe, expect, it } from 'vitest';
import { selectTools } from '@ebda/shared/smart-layer';

const cap = (id: string, en: string, examples: string[] = []) => ({
  id,
  status: 'live',
  policy: 'free',
  title: { en, ar: en },
  examples,
  appPaths: ['/x'],
});
const tool = (name: string, capabilityId: string, description: string) => ({
  name,
  capabilityId,
  policy: 'free',
  description,
});

describe('selectTools tie-break', () => {
  it('ranks the screen named for the asked action above an alphabetical neighbour', () => {
    const caps = new Map([
      ['orders.cancel', cap('orders.cancel', 'Cancel an order')],
      ['stock.backorders', cap('stock.backorders', 'Backorders')],
    ]);
    const reg = { caps } as never;
    // Both match "cancel" once through their description, so the scores are equal.
    const tools = [
      tool('backorders_list', 'stock.backorders', 'cancel a waiting item'),
      tool('orders_cancel_guide', 'orders.cancel', 'where to do it'),
    ] as never;
    const out = selectTools('cancel', tools, reg, {
      mode: 'answer-only',
      untrustedInContext: false,
    });
    expect(out.map(t => t.name)).toEqual(['orders_cancel_guide', 'backorders_list']);
  });
});
