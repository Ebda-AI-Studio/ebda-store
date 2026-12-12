// @vitest-environment jsdom
/**
 * Page settings > Image shapes > Hero banner must change the shop: from `sm` up the banner (single
 * and slider) is drawn in the chosen shape in every registered template, the space is reserved by
 * CSS (aspect-ratio), and a store that made no choice keeps the standard wide banner.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup } from '@testing-library/react';
import { heroAspectCss, getTemplateBaseline, type TemplateId } from '@ebda/shared';

vi.mock('next/image', () => ({
  __esModule: true,
  default: ({ alt }: { alt?: string }) => React.createElement('img', { alt }),
}));
vi.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children }: React.PropsWithChildren<{ href: string }>) =>
    React.createElement('a', { href }, children),
}));
vi.mock('../../apps/web/src/contexts/LanguageContext', () => ({
  useLanguage: () => ({ language: 'en', isRtl: false, t: (e: string) => e }),
  translations: {},
}));
vi.mock('../../apps/web/src/contexts/StoreContext', () => ({
  useStore: () => ({ store: { theme: {}, look: null }, layout: {} }),
  useStoreUrl: () => (p: string) => p,
}));
window.matchMedia ??= ((q: string) => ({
  matches: false,
  media: q,
  addEventListener: () => {},
  removeEventListener: () => {},
})) as never;

const { HeroBanner } = await import('../../apps/web/src/templates/shared/HeroBanner');
const { HeroSlider } = await import('../../apps/web/src/templates/shared/HeroSlider');
const { DahabHeroBanner, DahabHeroSlider } =
  await import('../../apps/web/src/templates/dahab/Hero');

afterEach(cleanup);
const TEMPLATES: TemplateId[] = ['dahab', 'qamar', 'souq', 'jasmine', 'lamma'];
const SHAPES = ['2.45:1', '16:9', '4:3'] as const;
const slide = { image: '/a.jpg', alt: 'a' };

describe('hero banner shape (Image shapes > Hero banner)', () => {
  for (const tpl of TEMPLATES) {
    for (const shape of SHAPES) {
      it(`${tpl}: ${shape} is drawn when it differs from the template's own, else the banner is as before`, () => {
        const css = heroAspectCss(shape, tpl);
        if (shape === getTemplateBaseline(tpl).sizing.heroAspect) expect(css).toBeUndefined();
        else expect(css).toBe(shape === '2.45:1' ? '2.45/1' : shape === '16:9' ? '16/9' : '4/3');
      });
    }
  }

  it('the banner reads the shape from sm up and reserves the space with aspect-ratio', () => {
    const { container } = render(<HeroBanner {...slide} desktopAspect="16/9" />);
    const section = container.querySelector('section') as HTMLElement;
    expect(section.className).toContain('sm:aspect-[var(--hero-d-aspect)]');
    expect(section.className).not.toContain('1920/700');
    expect(section.getAttribute('style')).toContain('--hero-d-aspect: 16/9');
  });

  it('the slider and every one of its slides use the same shape', () => {
    const { container } = render(
      <HeroSlider slides={[slide, { ...slide, image: '/b.jpg' }]} desktopAspect="4/3" />
    );
    const boxes = [...container.querySelectorAll('[style*="--hero-d-aspect"]')];
    expect(boxes.length).toBe(3);
    for (const b of boxes) expect(b.getAttribute('style')).toContain('--hero-d-aspect: 4/3');
  });

  it('the Dahab stage takes the picked shape from lg up (single and slider), else its fixed stage', () => {
    const one = render(<DahabHeroBanner {...slide} desktopAspect="4/3" />).container;
    const section = one.querySelector('section') as HTMLElement;
    expect(section.className).toContain('lg:aspect-[var(--hero-d-aspect)]');
    expect(section.getAttribute('style')).toContain('--hero-d-aspect: 4/3');
    const many = render(
      <DahabHeroSlider slides={[slide, { ...slide, image: '/b.jpg' }]} desktopAspect="4/3" />
    ).container.querySelector('section') as HTMLElement;
    expect(many.className).toContain('lg:aspect-[var(--hero-d-aspect)]');
    const plain = render(<DahabHeroBanner {...slide} />).container.querySelector(
      'section'
    ) as HTMLElement;
    expect(plain.className).toContain('lg:h-[min(84vh,760px)]');
    expect(plain.className).not.toContain('hero-d-aspect');
  });

  it('no choice made: no shape variable, the standard 1920/700 banner as today', () => {
    const { container } = render(<HeroBanner {...slide} />);
    expect(container.innerHTML).not.toContain('--hero-d-aspect:');
    expect(container.innerHTML).toContain('sm:aspect-[1920/700]');
    const slider = render(<HeroSlider slides={[slide, { ...slide, image: '/b.jpg' }]} />);
    expect(slider.container.innerHTML).not.toContain('--hero-d-aspect:');
  });
});
