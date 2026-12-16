// @vitest-environment jsdom
/**
 * The template gallery (brief B6): tabs read as business types in both languages (the food template is
 * reachable by «أكل» / Food), «All» groups every look under a heading and is the default for a store with no
 * look, there is NO details pane before a pick (the grid owns the width), the pane shows what the card
 * does not, the current look shows the muted line instead of the button, the selected tab scrolls into
 * view, and focus moves into the pane on a pick and back to the card on close. Applying is unchanged:
 * Preview carries the keep / reset choice.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within, act } from '@testing-library/react';
import {
  LOOKS,
  TEMPLATE_FAMILIES,
  builtLookTemplates,
  getLook,
  looksForTemplate,
} from '@ebda/shared';
import en from '../../../../../i18n/messages/en.json';
import ar from '../../../../../i18n/messages/ar.json';

let locale = 'en';
vi.mock('next-intl', () => ({ useLocale: () => locale }));
vi.mock('@/i18n/useT', () => ({
  useT: () => Object.assign((k: string) => k, { has: () => true }),
}));

import { TemplateGallery } from './TemplateGallery';
import { httpsOnly } from '../_lib/https-only';

const scrolled = vi.fn();
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  Element.prototype.scrollIntoView = function () {
    scrolled(this);
  };
  // run the pane's enter frame synchronously
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    cb(0);
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', () => {});
});
afterEach(() => {
  cleanup();
  locale = 'en';
  scrolled.mockClear();
});

const families = builtLookTemplates();
const qamar = looksForTemplate('qamar').filter(l => l.status === 'built');
const mount = (over: Partial<Parameters<typeof TemplateGallery>[0]> = {}) => {
  const onPreview = vi.fn();
  const onClose = vi.fn();
  render(
    <TemplateGallery
      currentLook={null}
      busy={false}
      onPreview={onPreview}
      onClose={onClose}
      {...over}
    />
  );
  return { onPreview, onClose };
};
const tabNames = () => screen.getAllByRole('tab').map(t => t.textContent);
const card = (id: string) => document.querySelector<HTMLInputElement>(`[data-look="${id}"]`)!;
const pane = () => screen.queryByTestId('gallery-detail');

describe('TemplateGallery tabs (business types)', () => {
  it('EN: All then one tab per built business type, named by tabEn', () => {
    mount();
    expect(tabNames()).toEqual([
      'tabAll',
      ...families.map(f => TEMPLATE_FAMILIES.find(x => x.id === f)!.tabEn),
    ]);
    expect(tabNames()).toEqual(
      expect.arrayContaining(['Fashion', 'Retail and electronics', 'Beauty', 'Food', 'Jewellery'])
    );
  });

  it('AR: tab labels are the short business types, and the food template is reachable by «أكل»', () => {
    locale = 'ar';
    mount();
    expect(tabNames()).toEqual(
      expect.arrayContaining(['أزياء', 'تجزئة وإلكترونيات', 'جمال وعناية', 'أكل', 'مجوهرات'])
    );
    fireEvent.click(screen.getByRole('tab', { name: 'أكل' }));
    const food = looksForTemplate('lamma').filter(l => l.status === 'built');
    expect(food.length).toBeGreaterThan(0);
    for (const l of food) expect(card(l.id)).toBeTruthy();
    // and only the food looks are listed on that tab
    expect(document.querySelectorAll('[data-look]').length).toBe(food.length);
  });

  it('the message files carry the All tab and the pane strings in both languages', () => {
    const pick = (m: typeof en) =>
      (m as unknown as { builder: { look: Record<string, string> } }).builder.look;
    expect(pick(en).tabAll).toBe('All');
    expect(pick(ar).tabAll).toBe('الكل');
    expect(pick(ar).tryCta).toBe('جرّبه على صفحتي');
    expect(pick(ar).thisIsCurrent).toBe('ده شكل متجرك الحالي.');
    expect(pick(ar).nothingChanges).toBe('مفيش حاجة هتتغير لحد ما تنشر.');
    expect(pick(ar).galleryDesign).toBe('ألوانك وخطوطك');
    expect(pick(ar).familyLine).toBe('قالب {family}');
    expect(pick(en).familyLine).toBe('{family} template');
    expect(pick(en).tryCta).toBe('Try it on my page');
    expect(pick(en).galleryDesign).toBe('Your colours and fonts');
    for (const k of Object.keys(pick(en))) expect(pick(ar)[k], `ar ${k}`).toBeTruthy();
  });

  it('a store with no look opens on All, grouped under a business-type heading per family', () => {
    mount();
    expect(screen.getByRole('tab', { name: 'tabAll' }).getAttribute('aria-selected')).toBe('true');
    const headings = screen.getAllByRole('heading', { level: 3 }).map(h => h.textContent);
    expect(headings).toEqual(families.map(f => TEMPLATE_FAMILIES.find(x => x.id === f)!.tabEn));
    const every = families.flatMap(f => looksForTemplate(f).filter(l => l.status === 'built'));
    expect(document.querySelectorAll('[data-look]').length).toBe(every.length);
  });

  it('a store with a look opens on its family tab', () => {
    mount({ currentLook: 'dahab.workshop' });
    expect(screen.getByRole('tab', { name: 'Jewellery' }).getAttribute('aria-selected')).toBe(
      'true'
    );
    expect(card('dahab.workshop')).toBeTruthy();
    expect(card('qamar.atelier')).toBeFalsy();
  });

  it('brings the selected tab into view when the tab changes', () => {
    mount();
    scrolled.mockClear();
    fireEvent.click(screen.getByRole('tab', { name: 'Food' }));
    const last = scrolled.mock.calls.at(-1)?.[0] as HTMLElement;
    expect(last.textContent).toBe('Food');
  });

  it('tabs mirror their arrow keys in Arabic', () => {
    locale = 'ar';
    mount();
    const tabs = screen.getAllByRole('tab');
    tabs[0]!.focus();
    fireEvent.keyDown(tabs[0]!, { key: 'ArrowLeft' });
    expect(tabs[1]!.getAttribute('aria-selected')).toBe('true');
  });
});

describe('TemplateGallery cards', () => {
  it('a card shows the picture (size set), the name, the muted family line and forWhom', () => {
    mount({ currentLook: qamar[0]!.id });
    const c = card(qamar[0]!.id).closest('label')!;
    const img = c.querySelector('img')!;
    // the gallery renders in English here: the English capture of the look (row 3417)
    expect(img.getAttribute('src')).toBe(`/looks/${qamar[0]!.id}.en.webp`);
    expect(img.getAttribute('width')).toBe('360');
    expect(img.getAttribute('loading')).toBe('lazy');
    expect(within(c).getByText(qamar[0]!.name.en)).toBeTruthy();
    expect(within(c).getByText('familyLine')).toBeTruthy();
    expect(within(c).getByText(qamar[0]!.forWhom.en)).toBeTruthy();
    expect(within(c).getByText('currentBadge')).toBeTruthy();
    expect(within(c).queryByText('✓')).toBeNull();
  });
});

describe('TemplateGallery card keyboard (roving tabindex)', () => {
  const cardsOf = () => [...document.querySelectorAll<HTMLElement>('[data-look]')];
  it('one tab stop per group; arrows move focus without picking; Home/End jump', () => {
    mount();
    fireEvent.click(screen.getByRole('tab', { name: 'Fashion' }));
    const c = cardsOf();
    expect(c.map(x => x.tabIndex)).toEqual([0, -1, -1, -1]);
    c[0]!.focus();
    fireEvent.keyDown(c[0]!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(c[1]);
    expect(pane()).toBeNull(); // moving never picks
    fireEvent.keyDown(c[1]!, { key: 'End' });
    expect(document.activeElement).toBe(c[3]); // End = the last of four
    fireEvent.keyDown(c[3]!, { key: 'Home' });
    expect(document.activeElement).toBe(c[0]);
    fireEvent.keyDown(c[0]!, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(c[0]); // clamps at the start
  });

  it('RTL swaps ArrowRight / ArrowLeft', () => {
    locale = 'ar';
    mount();
    fireEvent.click(screen.getByRole('tab', { name: 'أزياء' }));
    const c = cardsOf();
    c[0]!.focus();
    fireEvent.keyDown(c[0]!, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(c[1]);
    fireEvent.keyDown(c[1]!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(c[0]);
  });

  it('the picked card is the tab stop of its group', () => {
    mount({ currentLook: qamar[0]!.id });
    fireEvent.click(card(qamar[2]!.id));
    expect(cardsOf().map(x => x.tabIndex)).toEqual([-1, -1, 0, -1]);
  });

  it('All tab: every business-type group has its own tab stop', () => {
    mount();
    expect(cardsOf().filter(x => x.tabIndex === 0).length).toBe(families.length);
  });
});

describe('TemplateGallery details pane', () => {
  it('does not exist before a pick; the grid owns the full width (no empty column)', () => {
    mount();
    expect(pane()).toBeNull();
    expect(screen.queryByTestId('look-preview')).toBeNull();
    // a group of 3 looks gets three full-width columns, never a 4-column grid with an empty cell (Qamar has 4 now: its 4 columns are full)
    for (const g of document.querySelectorAll('[role="radiogroup"]'))
      if (g.querySelectorAll('[data-look]').length === 3)
        expect(g.className).not.toContain('xl:grid-cols-4');
  });

  it('a group of 4 or more looks uses 4 columns from 1280 before a pick, and 3 after', () => {
    const extra = { ...qamar[0]!, id: 'qamar.extra' as const };
    (LOOKS as unknown as unknown[]).push(extra);
    try {
      mount();
      fireEvent.click(screen.getByRole('tab', { name: 'Fashion' }));
      expect(document.querySelector('[role="radiogroup"]')!.className).toContain('xl:grid-cols-4');
      fireEvent.click(card(qamar[1]!.id));
      expect(document.querySelector('[role="radiogroup"]')!.className).not.toContain(
        'xl:grid-cols-4'
      );
    } finally {
      (LOOKS as unknown as unknown[]).pop();
    }
  });

  it('a pick opens it, the grid goes back to 3 columns, and focus moves into the pane', () => {
    mount({ currentLook: qamar[0]!.id });
    fireEvent.click(card(qamar[1]!.id));
    const p = pane()!;
    expect(p).toBeTruthy();
    expect(document.querySelector('[role="radiogroup"]')!.className).toContain('lg:grid-cols-3');
    expect(within(p).getByRole('heading', { name: qamar[1]!.name.en })).toBe(
      document.activeElement
    );
  });

  it('shows what the card does not: the idea, the business type, and no repeat of the card picture', () => {
    mount({ currentLook: qamar[0]!.id });
    fireEvent.click(card(qamar[1]!.id));
    const p = pane()!;
    expect(within(p).getByText(qamar[1]!.idea.en)).toBeTruthy();
    expect(within(p).getByText('Fashion and boutiques')).toBeTruthy();
    expect(p.querySelector(`img[src="/looks/${qamar[1]!.id}.webp"]`)).toBeNull();
    // no committed crops yet: the idea text only, no broken images
    expect(p.querySelectorAll('img').length).toBe(0);
  });

  it('shows the two crops and the demo link only for a look that has them', () => {
    const l = getLook(qamar[1]!.id)!;
    (l as { paneCrops?: boolean }).paneCrops = true;
    (l as { demoUrl?: string }).demoUrl = 'https://example.test/demo';
    try {
      mount({ currentLook: qamar[0]!.id });
      fireEvent.click(card(l.id));
      const srcs = [...pane()!.querySelectorAll('img')].map(i => i.getAttribute('src'));
      expect(srcs).toEqual([`/looks/${l.id}-product.webp`, `/looks/${l.id}-mobile.webp`]);
      const a = within(pane()!).getByText('demoLink').closest('a')!;
      expect(a.getAttribute('target')).toBe('_blank');
      expect(a.getAttribute('rel')).toContain('noopener');
    } finally {
      delete (l as { paneCrops?: boolean }).paneCrops;
      delete (l as { demoUrl?: string }).demoUrl;
    }
  });

  it('crops: a webp that fails to load is dropped, never a broken image', () => {
    const l = getLook(qamar[1]!.id)!;
    (l as { paneCrops?: boolean }).paneCrops = true;
    try {
      mount({ currentLook: qamar[0]!.id });
      fireEvent.click(card(l.id));
      const imgs = () => [...pane()!.querySelectorAll('img')];
      expect(imgs().length).toBe(2);
      fireEvent.error(imgs()[0]!);
      expect(imgs().map(i => i.getAttribute('src'))).toEqual([`/looks/${l.id}-mobile.webp`]);
      fireEvent.error(imgs()[0]!);
      expect(imgs().length).toBe(0);
    } finally {
      delete (l as { paneCrops?: boolean }).paneCrops;
    }
  });

  it('demoUrl is https only: http, javascript: and malformed values are not linked', () => {
    expect(httpsOnly('https://x.test/a')).toBe('https://x.test/a');
    for (const bad of ['http://x.test', 'javascript:alert(1)', 'data:text/html,x', 'nope', ''])
      expect(httpsOnly(bad)).toBeUndefined();
    const l = getLook(qamar[1]!.id)!;
    (l as { demoUrl?: string }).demoUrl = 'javascript:alert(1)';
    try {
      mount({ currentLook: qamar[0]!.id });
      fireEvent.click(card(l.id));
      expect(screen.queryByText('demoLink')).toBeNull();
    } finally {
      delete (l as { demoUrl?: string }).demoUrl;
    }
  });

  it('the current look shows the muted line instead of the button', () => {
    mount({ currentLook: qamar[0]!.id });
    fireEvent.click(card(qamar[0]!.id));
    expect(screen.queryByTestId('look-preview')).toBeNull();
    expect(screen.getByTestId('pane-current').textContent).toBe('thisIsCurrent');
    expect(within(pane()!).queryByText('galleryKeep')).toBeNull(); // keep / reset do nothing here
    expect(screen.getByText('nothingChanges')).toBeTruthy();
  });

  it('the primary button is full opacity (never disabled-looking), and passes the keep / reset choice', () => {
    const { onPreview } = mount({ currentLook: qamar[0]!.id });
    fireEvent.click(card(qamar[1]!.id));
    const btn = screen.getByTestId('look-preview') as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
    expect(btn.className).not.toMatch(/(^|\s)opacity-/); // only the disabled: variant dims
    expect(btn.className).toContain('w-full');
    const keep = within(pane()!).getByLabelText('galleryKeep') as HTMLInputElement;
    expect(keep.checked).toBe(true); // keep is the default
    fireEvent.click(btn);
    expect(onPreview).toHaveBeenLastCalledWith(qamar[1]!.id, 'keep');
    fireEvent.click(within(pane()!).getByLabelText('galleryReset'));
    fireEvent.click(btn);
    expect(onPreview).toHaveBeenLastCalledWith(qamar[1]!.id, 'reset');
  });

  it('while a preview is being prepared the button says so and a second click does nothing', () => {
    const { onPreview } = mount({ currentLook: qamar[0]!.id, busy: true });
    fireEvent.click(card(qamar[1]!.id));
    const btn = screen.getByTestId('look-preview');
    expect(btn.textContent).toBe('previewing');
    fireEvent.click(btn);
    expect(onPreview).not.toHaveBeenCalled();
  });

  it('Escape closes the pane first and returns focus to its card; the next Escape closes the gallery', () => {
    const { onClose } = mount();
    const c = card(qamar[1]!.id);
    fireEvent.click(screen.getByRole('tab', { name: 'Fashion' }));
    fireEvent.click(card(qamar[1]!.id));
    const dlg = screen.getByTestId('look-switch-pane');
    const ev = new Event('cancel', { cancelable: true });
    fireEvent(dlg, ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(pane()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(card(qamar[1]!.id));
    void c;
    fireEvent(dlg, new Event('cancel', { cancelable: true }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('the pane close button closes it and focus returns to the picked card', () => {
    mount();
    fireEvent.click(card(qamar[0]!.id));
    fireEvent.click(screen.getByTestId('pane-close'));
    expect(pane()).toBeNull();
    expect(document.activeElement).toBe(card(qamar[0]!.id));
  });

  it('a downward swipe on the sheet handle closes it', () => {
    mount();
    fireEvent.click(card(qamar[0]!.id));
    const handle = within(pane()!).getAllByRole('button', { name: 'closeLabel' })[0]!;
    fireEvent.pointerDown(handle, { clientY: 100 });
    fireEvent.pointerUp(handle, { clientY: 200 });
    expect(pane()).toBeNull();
  });

  it('slides from the end side and mirrors in RTL; instant under reduced motion', () => {
    locale = 'ar';
    vi.stubGlobal('requestAnimationFrame', () => 1); // hold the pane in its off-screen (pre-enter) state
    mount();
    fireEvent.click(card(qamar[0]!.id));
    const cls = pane()!.className;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    expect(cls).toContain('lg:translate-x-full');
    expect(cls).toContain('lg:rtl:-translate-x-full'); // the off-screen state mirrors
    expect(cls).toContain('motion-reduce:transition-none');
    expect(cls).toContain('duration-[250ms]');
  });
});

describe('TemplateGallery dialog', () => {
  it('is a modal dialog with an icon close button labelled «اقفل» and Escape wired to onClose', () => {
    const { onClose } = mount();
    const dlg = screen.getByTestId('look-switch-pane');
    expect(dlg.tagName).toBe('DIALOG');
    const close = screen.getByTestId('gallery-close');
    expect(close.getAttribute('aria-label')).toBe('closeLabel');
    expect(close.textContent).toBe('');
    expect(close.querySelector('svg')).toBeTruthy();
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalled();
    fireEvent(dlg, new Event('cancel', { cancelable: true }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('is RTL in Arabic', () => {
    locale = 'ar';
    mount();
    expect(screen.getByTestId('look-switch-pane').getAttribute('dir')).toBe('rtl');
  });

  it('keeps tabs and cards in step: act() settles the enter frame', () => {
    mount();
    act(() => {});
    expect(screen.getAllByRole('tab').length).toBe(families.length + 1);
  });
});
