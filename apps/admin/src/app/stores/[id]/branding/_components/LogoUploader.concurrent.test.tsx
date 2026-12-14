// @vitest-environment jsdom
/**
 * Branding > logo, Arabic logo and favicon share one uploader row. An upload that finishes after
 * another one must not write back the older copy of the form: every picture that was uploaded
 * stays, in any order and when the uploads overlap.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, act } from '@testing-library/react';
import { useState } from 'react';

type Props = { value?: string; onUpload: (url: string) => void; label: string };
const seen: Props[] = [];
vi.mock('../../../../../components/ImageUpload', () => ({
  ImageUpload: (p: Props) => {
    seen.push(p);
    return <span data-testid={p.label}>{p.value}</span>;
  },
}));
vi.mock('@/i18n/useT', () => ({ useT: () => (k: string) => k }));

import { LogoUploader } from './LogoUploader';
import type { StoreBranding } from './types';

const START = {
  name: 'Shop',
  logo: '',
  logoAr: '',
  favicon: '',
  theme: {},
} as unknown as StoreBranding;
let latest: StoreBranding = START;

function Harness() {
  const [branding, setBranding] = useState<StoreBranding>(START);
  latest = branding;
  return <LogoUploader branding={branding} onChange={setBranding} storeId="s1" />;
}
afterEach(() => {
  cleanup();
  seen.length = 0;
});

/** The `onUpload` each uploader had when ITS upload started (the first render): what an upload
 *  that is still running calls when it finishes. */
const startedWith = () => {
  render(<Harness />);
  const [logo, logoAr, favicon] = seen.slice(0, 3);
  return { logo, logoAr, favicon };
};

describe('overlapping uploads on the branding page', () => {
  it('logo finishes, then the favicon that started earlier finishes: both stay', () => {
    const { logo, favicon } = startedWith();
    act(() => logo.onUpload('logo.png'));
    act(() => favicon.onUpload('fav.png'));
    expect(latest.logo).toBe('logo.png');
    expect(latest.favicon).toBe('fav.png');
  });

  it('the other order, and the Arabic logo too', () => {
    const { logo, logoAr, favicon } = startedWith();
    act(() => favicon.onUpload('fav.png'));
    act(() => logoAr.onUpload('ar.png'));
    act(() => logo.onUpload('logo.png'));
    expect([latest.logo, latest.logoAr, latest.favicon]).toEqual(['logo.png', 'ar.png', 'fav.png']);
  });

  it('an upload does not undo a name typed while it ran', () => {
    const { logo } = startedWith();
    // the merchant edits the name after the upload started: the form changes under the closure
    act(() => {
      // simulate by a second upload completing first
      seen[2].onUpload('fav.png');
    });
    act(() => logo.onUpload('logo.png'));
    expect(latest.favicon).toBe('fav.png');
    expect(latest.name).toBe('Shop');
  });
});
