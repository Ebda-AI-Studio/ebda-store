/** Register 3812: `GET /admin/stores` now carries a time zone; a signed-out caller still gets nothing. */
import { describe, expect, it } from 'vitest';
import { API_BASE } from '../helpers/api-base';

describe('staff store list time zone', () => {
  it('gives a signed-out caller nothing', async () => {
    const res = await fetch(`${API_BASE}/admin/stores`);
    expect(res.status).toBe(401);
    expect(JSON.stringify(await res.json())).not.toContain('timezone');
  });
});
