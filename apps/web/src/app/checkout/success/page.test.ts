import { describe, it, expect, vi } from 'vitest';

const seen = vi.hoisted(() => ({ title: null as [string, string] | null }));
vi.mock('@/lib/seo/localized-metadata', () => ({
  localizedMetadata: async (o: { title: [string, string] }) => {
    seen.title = o.title;
    return {};
  },
}));
vi.mock('./SuccessClient', () => ({ default: () => null }));

import { generateMetadata } from './page';

describe('checkout success page title', () => {
  it('never says the order is "confirmed": an InstaPay order is still waiting for the transfer', async () => {
    await generateMetadata();
    expect(seen.title).not.toBeNull();
    const [en, ar] = seen.title!;
    expect(en).not.toMatch(/confirm/i);
    expect(ar).not.toContain('اتأكد');
  });
});
