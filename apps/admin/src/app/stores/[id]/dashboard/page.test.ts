import { describe, expect, it, vi } from 'vitest';

const redirect = vi.hoisted(() =>
  vi.fn((to: string) => {
    throw new Error(`NEXT_REDIRECT:${to}`);
  })
);
vi.mock('next/navigation', () => ({ redirect }));

import StoreDashboardRedirect from './page';

describe('/stores/<id>/dashboard', () => {
  it('goes to the store home, like /dashboard goes to the home', async () => {
    await expect(StoreDashboardRedirect({ params: Promise.resolve({ id: 's1' }) })).rejects.toThrow(
      'NEXT_REDIRECT:/stores/s1'
    );
    expect(redirect).toHaveBeenCalledWith('/stores/s1');
  });
});
