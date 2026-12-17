// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { useTranslations } from 'next-intl';

vi.mock('next/navigation', () => ({
  usePathname: () => '/stores/s1/orders',
  useSearchParams: () => new URLSearchParams(''),
}));

import { AdminIntlProvider } from '../AdminIntlProvider';

function Screen() {
  const t = useTranslations('orders');
  return <p>{t('title')}</p>;
}

describe('AdminIntlProvider on the server', () => {
  it('renders from exactly the texts the layout picked, without fetching or sharing state between requests', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const html = renderToString(
      <AdminIntlProvider locale="ar" messages={{ orders: { title: 'الطلبات' } }}>
        <Screen />
      </AdminIntlProvider>
    );
    expect(html).toContain('الطلبات');
    // A second request with different messages sees only its own (no module-level catalogue on the server).
    const other = renderToString(
      <AdminIntlProvider locale="ar" messages={{ orders: { title: 'Orders-2' } }}>
        <Screen />
      </AdminIntlProvider>
    );
    expect(other).toContain('Orders-2');
    expect(other).not.toContain('الطلبات');
    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
