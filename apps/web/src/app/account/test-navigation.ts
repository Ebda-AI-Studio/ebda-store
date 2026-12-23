/**
 * The next/navigation stand-in for the account page tests. It has every hook, so a shared part of these pages that
 * starts to read one (the load error reads the pathname) does not break a test that never needed it.
 *
 *   vi.mock('next/navigation', async () => (await import('./test-navigation')).navigationMock());
 *
 * Pass only the hooks a test cares about.
 */
type Hook = 'useRouter' | 'usePathname' | 'useParams' | 'useSearchParams';

// pq-allow(unused-export): the account page tests load it with import('./test-navigation'), which the checker does not follow
export function navigationMock(own: Partial<Record<Hook, () => unknown>> = {}) {
  const stay = () => undefined;
  // One object each: pages use them as effect dependencies.
  const router = { push: stay, replace: stay, back: stay, refresh: stay, prefetch: stay };
  const params = {};
  const search = new URLSearchParams();
  return {
    useRouter: () => router,
    usePathname: () => '/account',
    useParams: () => params,
    useSearchParams: () => search,
    ...own,
  };
}
