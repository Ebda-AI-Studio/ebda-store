'use client';

import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { takeEmailedToken } from '../../../../../../apps/web/src/lib/emailed-token';

/** The storefront reset page's own sequence: read the token once in a mount effect, keep it in memory. */
export default function ResetPage() {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const [token, setToken] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    setToken(takeEmailedToken());
  }, []);
  // A new link opened in THIS tab (only the fragment differs: no page load): the same read the real pages do.
  useEffect(() => {
    const onHashChange = () => {
      if (new URLSearchParams(window.location.hash.replace(/^#/, '')).get('token'))
        setToken(takeEmailedToken());
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);
  return (
    <main>
      <p data-testid="token">{token === undefined ? 'reading' : (token ?? 'none')}</p>
      <p data-testid="router-path">{pathname + (search ? `?${search}` : '')}</p>
      <Link href="/other">go elsewhere</Link>
      <button type="button" onClick={() => router.refresh()}>
        refresh
      </button>
    </main>
  );
}
