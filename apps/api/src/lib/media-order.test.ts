import { describe, it, expect } from 'vitest';
import { orderMediaForPicker } from './media-order';

type MediaListItem = Parameters<typeof orderMediaForPicker>[0][number];

const S = 'stores/11111111-1111-1111-1111-111111111111';
const it_ = (path: string, lastModified: string): MediaListItem => ({
  key: `${S}/${path}`,
  url: `https://m/${path}`,
  size: 1,
  lastModified,
});

describe('orderMediaForPicker (the editor Choose image list)', () => {
  const items = [
    it_('logos/logo.png', '2026-12-09T10:00:00Z'),
    it_('logos/logo.w480.webp', '2026-12-09T10:00:01Z'),
    it_('logos/logo.w960.webp', '2026-12-09T10:00:02Z'),
    it_('logos/logo.w1600.webp', '2026-12-09T10:00:03Z'),
    it_('branding/favicon.png', '2026-12-09T10:05:00Z'),
    it_('products/old.jpg', '2026-12-01T10:00:00Z'),
    it_('products/old.w480.webp', '2026-12-01T10:00:01Z'),
    it_('hero/banner.jpg', '2026-12-05T10:00:00Z'),
    it_('builder/new.png', '2026-12-08T10:00:00Z'),
    it_('misc/icon-192.png', '2026-12-09T09:00:00Z'),
  ];
  const out = orderMediaForPicker(items).map(i => i.key.replace(`${S}/`, ''));

  it('shows each picture once: no resized copy', () => {
    expect(out.filter(k => /\.w(480|960|1600)\.webp$/.test(k))).toEqual([]);
    expect(out).toHaveLength(6);
  });
  it('shop pictures first (newest first), logos and icons after (newest first)', () => {
    expect(out).toEqual([
      'builder/new.png',
      'hero/banner.jpg',
      'products/old.jpg',
      'branding/favicon.png',
      'logos/logo.png',
      'misc/icon-192.png',
    ]);
  });
  it('tells a logo or an icon from a picture (a product called logo-tee is a picture)', () => {
    const group = (path: string) =>
      orderMediaForPicker([
        it_(path, '2026-12-09T00:00:00Z'),
        it_('hero/x.jpg', '2020-01-01T00:00:00Z'),
      ])[0].key.endsWith(path);
    expect(group('products/shoe.jpg')).toBe(true); // newer and a picture: first
    expect(group('logos/a.png')).toBe(false); // newer but a logo: after the banner
    expect(group('misc/favicon-32.png')).toBe(false);
    expect(group('products/logo-tee.jpg')).toBe(true);
  });
});
