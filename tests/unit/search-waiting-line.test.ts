import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ReadyForm } from '../../packages/ui/src/components/ReadyForm';
import { PAGE_NOT_READY_COPY } from '../../packages/shared/src/utils';

/** A search box with no button must not tell the shopper that "the button" will work. */
describe('the waiting line of a form', () => {
  const html = (searchOnly?: boolean) =>
    renderToStaticMarkup(createElement(ReadyForm, { searchOnly }));

  it('speaks of search on a box that has no button', () => {
    const out = html(true);
    expect(out).toContain(PAGE_NOT_READY_COPY.en.waitingSearch);
    expect(out).toContain(PAGE_NOT_READY_COPY.ar.waitingSearch);
    expect(out).not.toContain(PAGE_NOT_READY_COPY.en.waiting);
    expect(out).not.toContain(PAGE_NOT_READY_COPY.ar.waiting);
    expect(out).not.toMatch(/searchOnly/i);
  });

  it('keeps the button sentence everywhere else', () => {
    expect(html()).toContain(PAGE_NOT_READY_COPY.en.waiting);
  });
});
