// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { cleanup, render, screen, fireEvent, within } from '@testing-library/react';
import { LOOKS, builtLookTemplates, builtLooks, getLook } from '@ebda/shared';
import { LookPicker } from './LookPicker';

vi.mock('@/i18n/useT', () => ({
  useT: () => Object.assign((key: string) => key, { has: () => true }),
}));

afterEach(cleanup);

const FIRST = builtLookTemplates()[0]!;
const tabs = () => screen.getAllByRole('tab');
const activeTab = () => tabs().find(t => t.getAttribute('aria-selected') === 'true')!;

describe('LookPicker (registry-driven: built templates and looks only)', () => {
  it('renders one tab per BUILT template, in registry order, with the registry labels', () => {
    render(<LookPicker value={null} onChange={() => {}} locale="en" />);
    expect(screen.getByRole('tablist')).toBeTruthy();
    expect(tabs()).toHaveLength(builtLookTemplates().length);
    // Ahmad (SETUP-LOOK-NO-ALL-1): no «All» tab here; the business-type tabs (tabEn) in registry order.
    expect(tabs().map(t => t.textContent)).toEqual([
      'Fashion',
      'Retail and electronics',
      'Beauty',
      'Food',
      'Jewellery',
    ]);
    expect(activeTab()).toBe(tabs()[0]); // no look yet: the first kind of business
  });

  it('offers only built looks under the active tab', () => {
    render(<LookPicker value={null} onChange={() => {}} locale="en" />);
    expect(screen.getAllByRole('radio')).toHaveLength(
      builtLooks().filter(l => l.template === FIRST).length
    ); // opens on the first kind
    fireEvent.click(screen.getByRole('tab', { name: 'Fashion' }));
    const built = builtLooks().filter(l => l.template === FIRST);
    expect(screen.getAllByRole('radio')).toHaveLength(built.length);
    for (const l of built) {
      const card = screen.getByRole('radio', { name: new RegExp(l.name.en) });
      expect(within(card.closest('label')!).getByText(l.forWhom.en)).toBeTruthy();
      expect(within(card.closest('label')!).getByText('familyLine')).toBeTruthy();
    }
  });

  it('renders Arabic copy from the registry and is RTL', () => {
    const { container } = render(<LookPicker value={null} onChange={() => {}} locale="ar" />);
    expect((container.firstChild as HTMLElement).getAttribute('dir')).toBe('rtl');
    const l = builtLooks()[0]!;
    const card = screen.getByRole('radio', { name: new RegExp(l.name.ar) });
    expect(within(card.closest('label')!).getByText(l.forWhom.ar)).toBeTruthy();
  });

  it('tabs control a tabpanel that wraps the radiogroup and is labelled by the active tab', () => {
    render(<LookPicker value={null} onChange={() => {}} locale="en" />);
    const panel = screen.getByRole('tabpanel');
    expect(activeTab().getAttribute('aria-controls')).toBe(panel.id);
    expect(panel.getAttribute('aria-labelledby')).toBe(activeTab().id);
    expect(within(panel).getAllByRole('radiogroup').length).toBeGreaterThan(0);
  });

  it('is LTR in English', () => {
    const { container } = render(<LookPicker value={null} onChange={() => {}} locale="en" />);
    expect((container.firstChild as HTMLElement).getAttribute('dir')).toBe('ltr');
  });

  // Builder e2e (ar/en x 390/820/1280) picks a look as `label` > real radio named by the look name.
  // This fails if a card stops being a native radio inside its label, or loses its exact name.
  it('never offers an All tab and the tab strip needs no scroll bar on a desktop card', () => {
    for (const value of [null, 'qamar.vitrine' as const]) {
      render(<LookPicker value={value} onChange={() => {}} locale="en" />);
      expect(screen.queryByRole('tab', { name: 'tabAll' })).toBeNull();
      const cls = screen.getByRole('tablist').className;
      expect(cls).toMatch(/\bsm:flex-wrap\b/);
      expect(cls).toMatch(/\bsm:overflow-visible\b/);
      expect(cls).toContain('[scrollbar-width:none]');
      cleanup();
    }
  });

  it('every look card is a native radio inside a label, in a named radiogroup, named by the look name', () => {
    for (const locale of ['en', 'ar'] as const) {
      render(<LookPicker value={null} onChange={() => {}} locale={locale} />);
      for (const group of screen.getAllByRole('radiogroup'))
        expect(
          group.getAttribute('aria-label') ?? group.getAttribute('aria-labelledby')
        ).toBeTruthy();
      const cards = screen.getAllByRole('radio');
      expect(cards).toHaveLength(builtLooks().filter(l => l.template === FIRST).length);
      for (const c of cards) {
        const look = LOOKS.find(l => l.id === c.getAttribute('data-look'))!;
        expect(c.tagName).toBe('INPUT');
        expect((c as HTMLInputElement).type).toBe('radio');
        expect(c.closest('label')).not.toBeNull();
        expect(c.getAttribute('aria-label')).toBe(look.name[locale]);
        expect(screen.getByRole('radio', { name: look.name[locale] })).toBe(c);
      }
      cleanup();
    }
  });

  it('clicking a look label picks it, also when it is already the picked one', () => {
    const onChange = vi.fn();
    render(<LookPicker value="qamar.vitrine" onChange={onChange} locale="en" />);
    const l = getLook('qamar.vitrine')!;
    fireEvent.click(screen.getByRole('radio', { name: l.name.en }).closest('label')!);
    expect(onChange).toHaveBeenCalledWith('qamar.vitrine');
  });

  it('selecting a look calls onChange with its id', () => {
    const onChange = vi.fn();
    render(<LookPicker value={null} onChange={onChange} locale="en" />);
    const l = getLook('qamar.lookbook')!;
    fireEvent.click(screen.getByRole('radio', { name: new RegExp(l.name.en) }));
    expect(onChange).toHaveBeenCalledWith('qamar.lookbook');
  });

  it('opens on the tab of the current value and marks it checked', () => {
    render(<LookPicker value="qamar.vitrine" onChange={() => {}} locale="en" />);
    expect(activeTab().textContent).toBe('Fashion');
    const l = getLook('qamar.vitrine')!;
    expect(
      (screen.getByRole('radio', { name: new RegExp(l.name.en) }) as HTMLInputElement).checked
    ).toBe(true);
  });

  it('an existing store on an unbuilt look still sees it (and only it), but nothing unbuilt is added', () => {
    // Every look is built since Phase B5: flip one back for the check.
    const current = LOOKS.find(l => l.id === 'dahab.giftbox')!;
    const before = current.status;
    (current as { status: string }).status = 'designed';
    try {
      const builtTemplates = builtLookTemplates().length;
      render(<LookPicker value={current.id} onChange={() => {}} locale="en" />);
      expect(activeTab().getAttribute('aria-selected')).toBe('true');
      // The store's own unbuilt look is shown (checked), beside the template's built ones and nothing else.
      const radios = screen.getAllByRole('radio');
      const siblings = builtLooks().filter(l => l.template === current.template);
      expect(radios).toHaveLength(siblings.length + 1);
      expect(radios.filter(r => (r as HTMLInputElement).checked)).toHaveLength(1);
      expect(
        (screen.getByRole('radio', { name: new RegExp(current.name.en) }) as HTMLInputElement)
          .checked
      ).toBe(true);
      expect(tabs()).toHaveLength(builtTemplates);
    } finally {
      (current as { status: string }).status = before;
    }
  });

  it('every look thumbnail is decorative (the card text names it) and points at its look, on every tab', () => {
    render(<LookPicker value={null} onChange={() => {}} locale="ar" />);
    for (let i = 0; i < tabs().length; i++) {
      fireEvent.click(tabs()[i]!);
      const cards = screen.getAllByRole('radio');
      expect(cards.length).toBeGreaterThan(0);
      for (const c of cards) {
        const look = LOOKS.find(l => l.id === c.getAttribute('data-look'))!;
        expect(look.status).toBe('built');
        const lab = c.closest('label')!;
        expect(lab.textContent).toContain(look.name.ar);
        const img = lab.querySelector('img')!;
        expect(img.getAttribute('alt')).toBe('');
        expect(img.getAttribute('src')).toBe(`/looks/${look.id}.webp`);
      }
    }
  });

  // Mutation check: flip a template's looks back to designed and the picker must lose its tab with no
  // component edit (this is what made Dahab appear when it shipped; Souq, Jasmine and Lamma did the same).
  it('MUTATION: flipping a built template back removes its tab; flipping it to built adds it', () => {
    const dahab = LOOKS.filter(l => l.template === 'dahab');
    const before = dahab.map(l => l.status);
    try {
      dahab.forEach(l => ((l as { status: string }).status = 'designed'));
      render(<LookPicker value={null} onChange={() => {}} locale="en" />);
      expect(screen.queryByRole('tab', { name: 'Jewellery' })).toBeNull();
      cleanup();
      (dahab[0] as { status: string }).status = 'built';
      render(<LookPicker value={null} onChange={() => {}} locale="en" />);
      expect(screen.getByRole('tab', { name: 'Jewellery' })).toBeTruthy();
      expect(tabs()).toHaveLength(builtLookTemplates().length);
    } finally {
      dahab.forEach((l, i) => ((l as { status: string }).status = before[i]!));
    }
  });

  it('cards are one tab stop per group and arrow keys move focus (RTL-aware) without picking', () => {
    const onChange = vi.fn();
    render(<LookPicker value={null} onChange={onChange} locale="ar" />);
    fireEvent.click(screen.getByRole('tab', { name: 'أزياء' }));
    const c = screen.getAllByRole('radio');
    expect(c.map(x => x.tabIndex)).toEqual([0, -1, -1, -1]);
    c[0]!.focus();
    fireEvent.keyDown(c[0]!, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(c[1]);
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('look previews in the setup language (row 3417)', () => {
  beforeAll(() => {
    // jsdom has no <dialog>.showModal
    HTMLDialogElement.prototype.showModal = function () {
      this.setAttribute('open', '');
    };
  });

  it('the English setup shows English thumbnails, the Arabic setup the Arabic ones', () => {
    const { container, rerender } = render(
      <LookPicker value={null} onChange={() => {}} locale="en" />
    );
    const srcs = () =>
      Array.from(container.querySelectorAll('img')).map(i => i.getAttribute('src'));
    expect(srcs().length).toBeGreaterThan(0);
    for (const s of srcs()) expect(s).toMatch(/^\/looks\/[a-z]+\.[a-z]+\.en\.webp$/);
    rerender(<LookPicker value={null} onChange={() => {}} locale="ar" />);
    for (const s of srcs()) expect(s).toMatch(/^\/looks\/[a-z]+\.[a-z]+\.webp$/);
  });

  it('every look has a Preview button (44 px target, outside the radio label) that opens a larger picture in that language', () => {
    const onChange = vi.fn();
    render(<LookPicker value={null} onChange={onChange} locale="en" />);
    const first = builtLooks().filter(l => l.template === FIRST)[0]!;
    const open = document.querySelector<HTMLButtonElement>(`[data-look-preview="${first.id}"]`)!;
    expect(open).toBeTruthy();
    expect(open.closest('label')).toBeNull();
    expect(open.className).toContain('h-11'); // the shared Button's 44 px size
    fireEvent.click(open);
    // opening a preview never picks the look
    expect(onChange).not.toHaveBeenCalled();
    const dialog = screen.getByTestId('look-preview-dialog');
    expect(within(dialog).getByText(first.name.en)).toBeTruthy();
    expect(within(dialog).getByTestId('look-preview-image').getAttribute('src')).toBe(
      `/looks/large/${first.id}.en.webp`
    );
    fireEvent.click(within(dialog).getByTestId('look-preview-pick'));
    expect(onChange).toHaveBeenCalledWith(first.id);
    expect(screen.queryByTestId('look-preview-dialog')).toBeNull();
  });

  it('Escape (cancel / close) in the preview closes only the preview, not the dialog it sits in (the builder gallery)', () => {
    const outerCancel = vi.fn();
    const outerClose = vi.fn();
    render(
      <dialog open onCancel={outerCancel} onClose={outerClose} data-testid="outer">
        <LookPicker value={null} onChange={() => {}} locale="en" />
      </dialog>
    );
    const first = builtLooks().filter(l => l.template === FIRST)[0]!;
    fireEvent.click(
      document.querySelector<HTMLButtonElement>(`[data-look-preview="${first.id}"]`)!
    );
    const preview = screen.getByTestId('look-preview-dialog');
    fireEvent(preview, new Event('cancel', { bubbles: true, cancelable: true }));
    expect(screen.queryByTestId('look-preview-dialog')).toBeNull(); // the preview closed
    expect(outerCancel).not.toHaveBeenCalled();
    // and the close event the browser fires after it
    fireEvent.click(
      document.querySelector<HTMLButtonElement>(`[data-look-preview="${first.id}"]`)!
    );
    fireEvent(screen.getByTestId('look-preview-dialog'), new Event('close', { bubbles: true }));
    expect(outerClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('outer')).toBeTruthy(); // the outer dialog is still there
  });

  it('the Arabic setup opens the Arabic picture, right to left', () => {
    render(<LookPicker value={null} onChange={() => {}} locale="ar" />);
    const first = builtLooks().filter(l => l.template === FIRST)[0]!;
    fireEvent.click(
      document.querySelector<HTMLButtonElement>(`[data-look-preview="${first.id}"]`)!
    );
    const dialog = screen.getByTestId('look-preview-dialog');
    expect(dialog.getAttribute('dir')).toBe('rtl');
    expect(within(dialog).getByTestId('look-preview-image').getAttribute('src')).toBe(
      `/looks/large/${first.id}.ar.webp`
    );
  });
});
