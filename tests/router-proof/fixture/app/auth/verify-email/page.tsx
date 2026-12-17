'use client';

import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { takeEmailedToken } from '../../../../../../apps/web/src/lib/emailed-token';

/** The storefront verify page's own sequence: read the token in a mount effect, and again when a new link is opened in this tab. */
export default function VerifyPage() {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const [token, setToken] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    setToken(takeEmailedToken());
  }, []);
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
