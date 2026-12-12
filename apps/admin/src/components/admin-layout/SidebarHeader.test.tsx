// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('@/i18n/useT', () => ({ useT: () => (k: string) => k }));
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('next/image', () => ({ default: ({ alt }: { alt: string }) => <img alt={alt} /> }));

import { SidebarHeader } from './SidebarHeader';

afterEach(cleanup);

describe('SidebarHeader', () => {
  it('says the brand name once: the logo beside the name is decorative', () => {
    render(<SidebarHeader mode="super_admin" isStoreAdminWithBranding={false} />);
    expect(screen.getByText('brandAlt')).toBeTruthy();
    expect(screen.queryByAltText('brandAlt')).toBeNull();
  });
});
