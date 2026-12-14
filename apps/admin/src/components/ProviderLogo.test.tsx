// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PROVIDER_CATALOG, SOCIAL_LOGO_CODES } from '@ebda/shared';
import { ProviderLogo } from './ProviderLogo';

describe('ProviderLogo', () => {
  it('renders an img with the provider name as alt for a vendored asset', () => {
    render(<ProviderLogo code="paymob" name="Paymob" />);
    expect(screen.getByAltText('Paymob')).toBeTruthy();
  });
  it('renders a labelled wordmark when there is no asset', () => {
    render(<ProviderLogo code="snapchat" name="Snapchat" />);
    expect(screen.getByRole('img', { name: 'Snapchat' })).toBeTruthy();
  });
  it('renders something accessible for every catalog provider', () => {
    for (const p of PROVIDER_CATALOG) {
      const { unmount } = render(<ProviderLogo code={p.code} name={p.name.en} />);
      expect(screen.getByTestId(`provider-logo-${p.code}`)).toBeTruthy();
      unmount();
    }
  });

  it('renders the official logo for geidea and every social platform except snapchat', () => {
    for (const code of ['geidea', ...SOCIAL_LOGO_CODES.filter(c => c !== 'snapchat')]) {
      const { unmount } = render(<ProviderLogo code={code} name={code} size="sm" />);
      expect(screen.getByAltText(code)).toBeTruthy();
      unmount();
    }
  });

  it('renders a labelled wordmark for snapchat and an unknown key', () => {
    for (const code of ['snapchat', 'wikidata']) {
      const { unmount } = render(<ProviderLogo code={code} name={code} size="sm" />);
      expect(screen.getByRole('img', { name: code })).toBeTruthy();
      unmount();
    }
  });
});

describe('ProviderLogo tile colour (mylerz has a white "my")', () => {
  it('a mark with light parts gets a dark tile; every other mark stays on white', () => {
    const { unmount } = render(<ProviderLogo code="mylerz" name="Mylerz" />);
    expect(screen.getByTestId('provider-logo-mylerz').className).toContain('bg-black');
    unmount();
    for (const code of ['bosta', 'shipblu', 'aramex', 'paymob', 'kashier']) {
      const r = render(<ProviderLogo code={code} name={code} />);
      expect(screen.getByTestId(`provider-logo-${code}`).className).toContain('bg-white');
      r.unmount();
    }
  });
});

describe('ProviderLogo tile (a wide mark is contained, never cropped)', () => {
  it('every asset mark fills a clipped, padded tile with object-contain, in both sizes', () => {
    for (const size of ['sm', 'md'] as const) {
      for (const code of ['mylerz', 'bosta', 'shipblu', 'aramex', 'paymob']) {
        const { unmount } = render(<ProviderLogo code={code} name={code} size={size} />);
        const tile = screen.getByTestId(`provider-logo-${code}`);
        expect(tile.className).toContain('overflow-hidden');
        expect(tile.className).toContain('p-1');
        const img = screen.getByAltText(code);
        expect(img.className).toContain('h-full');
        expect(img.className).toContain('w-full');
        expect(img.className).toContain('object-contain');
        // the old classes that let a 213x64 mark overflow its tile
        expect(img.className).not.toContain('w-auto');
        unmount();
      }
    }
  });
});
