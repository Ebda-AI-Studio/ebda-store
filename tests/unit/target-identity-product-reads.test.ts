import { describe, it, expect, vi, beforeEach } from 'vitest';

const rows = vi.fn();
vi.mock('../../apps/api/src/smart-layer/identity-reads', () => ({
  identityRows: (...a: unknown[]) => rows(...a),
}));

import { nameProducts } from '../../apps/api/src/smart-layer/target-identity';

describe('nameProducts reads the catalogue only when a target is this store product', () => {
  beforeEach(() => rows.mockReset());

  it('no ids: no product read at all', async () => {
    rows.mockResolvedValue([]);
    const out = await nameProducts('s1', []);
    expect(out.size).toBe(0);
    expect(rows).not.toHaveBeenCalled();
  });

  it('ids that are not of this store: only the id lookup, no catalogue read', async () => {
    rows.mockResolvedValue([]);
    const out = await nameProducts('s1', ['p-other']);
    expect(out.size).toBe(0);
    expect(rows).toHaveBeenCalledTimes(1);
    expect(rows.mock.calls[0][2]).toEqual({ id: { in: ['p-other'] } });
  });

  it('an id of this store still reads the catalogue for look-alike names', async () => {
    rows.mockImplementation(async (_s: string, _k: string, where: Record<string, unknown> = {}) =>
      'deletedAt' in where
        ? [
            { id: 'p1', name: 'Mug', nameAr: 'كوب' },
            { id: 'p2', name: 'Lamp', nameAr: 'مصباح' },
          ]
        : [{ id: 'p1', name: 'Mug', nameAr: 'كوب' }]
    );
    const out = await nameProducts('s1', ['p1']);
    expect(out.has('p1')).toBe(true);
    expect(rows.mock.calls.some(c => 'deletedAt' in (c[2] ?? {}))).toBe(true);
  });
});
