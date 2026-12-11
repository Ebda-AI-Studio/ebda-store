// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { Disclosure } from '@/components/ui/Disclosure';
import {
  SECTION_IDS,
  defaultOpenSections,
  sectionDomId,
  useProductSections,
  type SectionId,
} from './useProductSections';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('defaultOpenSections (B7.4)', () => {
  it('opens basics, photos, price and stock; everything else starts closed', () => {
    const open = defaultOpenSections();
    expect(SECTION_IDS.filter(id => open[id]).sort()).toEqual(
      ['basic', 'inventory', 'media', 'pricing', 'sizes'].sort()
    );
  });

  it('opens product details that already hold facts, and gold pricing that is on', () => {
    expect(defaultOpenSections({ hasFacts: true }).facts).toBe(true);
    expect(defaultOpenSections({ goldOn: true }).gold).toBe(true);
    expect(defaultOpenSections({ hasFacts: false, goldOn: false }).facts).toBe(false);
  });
});

function Host({ refuseWith }: { refuseWith: SectionId }) {
  const { open, setSectionOpen, reveal } = useProductSections();
  return (
    <div>
      {(['pricing', 'seo'] as const).map(id => (
        <Disclosure
          key={id}
          variant="card"
          id={sectionDomId(id)}
          title={id}
          open={open[id]}
          onOpenChange={v => setSectionOpen(id, v)}
        >
          <p>{id} body</p>
        </Disclosure>
      ))}
      <button type="button" onClick={() => reveal(refuseWith)}>
        save
      </button>
    </div>
  );
}

describe('a section with a validation error opens itself and scrolls into view', () => {
  it('opens the closed card and scrolls it into view', () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => {
      cb(0);
      return 0;
    });
    render(<Host refuseWith="seo" />);
    const seo = screen.getByRole('button', { name: 'seo' });
    expect(seo.getAttribute('aria-expanded')).toBe('false');
    act(() => {
      fireEvent.click(screen.getByText('save'));
    });
    expect(seo.getAttribute('aria-expanded')).toBe('true');
    expect(scroll).toHaveBeenCalledTimes(1);
    expect((scroll.mock.contexts[0] as HTMLElement).id).toBe(sectionDomId('seo'));
  });

  it('keeps an already open card open', () => {
    Element.prototype.scrollIntoView = vi.fn();
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => {
      cb(0);
      return 0;
    });
    render(<Host refuseWith="pricing" />);
    const pricing = screen.getByRole('button', { name: 'pricing' });
    expect(pricing.getAttribute('aria-expanded')).toBe('true');
    act(() => {
      fireEvent.click(screen.getByText('save'));
    });
    expect(pricing.getAttribute('aria-expanded')).toBe('true');
  });
});

describe('Disclosure card variant', () => {
  it('is a button with aria-expanded, shows its summary only while closed, and closes again', () => {
    render(
      <Disclosure variant="card" title="السعر" summary="السعر 1,450 ج.م · خصم 10%">
        <p>body</p>
      </Disclosure>
    );
    const b = screen.getByRole('button', { name: /السعر/ });
    expect(b.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByText('السعر 1,450 ج.م · خصم 10%')).toBeTruthy();
    fireEvent.click(b);
    expect(b.getAttribute('aria-expanded')).toBe('true');
    expect(screen.queryByText('السعر 1,450 ج.م · خصم 10%')).toBeNull();
    fireEvent.click(b);
    expect(b.getAttribute('aria-expanded')).toBe('false');
  });
});
