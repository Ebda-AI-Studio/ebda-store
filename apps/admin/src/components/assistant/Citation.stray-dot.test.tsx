// @vitest-environment jsdom
/** Register 3513: a lone "." after a «Show me where» chip is not drawn as a line of its own. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import React from 'react';

vi.mock('next/link', () => ({
  default: (p: { href: string; className?: string; children: React.ReactNode }) => (
    <a href={p.href} className={p.className}>
      {p.children}
    </a>
  ),
}));
vi.mock('@/components/ui/Button', () => ({
  buttonVariants: (o: { className?: string }) => o.className ?? '',
}));
vi.mock('@/i18n/useT', () => ({ useT: () => (k: string) => k }));

import { Segments } from './Citation';

afterEach(cleanup);

const chip = { kind: 'cap', label: 'Orders', appPath: '/orders' } as never;

describe('Segments: stray punctuation after a chip', () => {
  it('drops a punctuation-only text piece that follows a chip', () => {
    const { container } = render(
      <Segments
        segments={[
          { kind: 'text', text: 'Open the order page' },
          chip,
          { kind: 'text', text: '.' },
        ]}
        storeId="s1"
        onNavigate={() => undefined}
      />
    );
    expect(container.textContent).toContain('Open the order page');
    expect(container.textContent?.trim().endsWith('.')).toBe(false);
  });
  it('keeps a real sentence after a chip, and a full stop inside a sentence', () => {
    const { container } = render(
      <Segments
        segments={[chip, { kind: 'text', text: ' then press Save.' }]}
        storeId="s1"
        onNavigate={() => undefined}
      />
    );
    expect(container.textContent).toContain('then press Save.');
  });
  it('keeps the first piece when the whole reply is a lone dot (nothing to attach it to)', () => {
    const { container } = render(
      <Segments
        segments={[{ kind: 'text', text: '.' }]}
        storeId="s1"
        onNavigate={() => undefined}
      />
    );
    expect(container.textContent).toBe('.');
  });
  it('drops a bracketed full stop and a dot between two chips (register 3673)', () => {
    const { container } = render(
      <Segments
        segments={[chip, { kind: 'text', text: ').' }, chip, { kind: 'text', text: '\n.' }]}
        storeId="s1"
        onNavigate={() => undefined}
      />
    );
    expect(container.textContent).not.toContain('.');
    expect(container.textContent).not.toContain(')');
  });
  // The live shape: the model's "." after its chip and the server's "nothing was changed" note reach the panel as ONE merged piece.
  it.each([
    ['opens', '.\n\nNothing was changed.', '\n\nNothing was changed.'],
    ['closes', 'Open the order.\n.', 'Open the order.\n'],
    ['sits inside', 'First.\n).\nSecond.', 'First.\n\nSecond.'],
  ])('cuts a punctuation-only line that %s a longer piece', (_where, text, expected) => {
    const { container } = render(
      <Segments
        segments={[chip, { kind: 'text', text }, chip]}
        storeId="s1"
        onNavigate={() => undefined}
      />
    );
    expect(container.querySelector(':scope > span[dir="auto"]')!.textContent).toBe(expected);
  });
  it('keeps a lone dash between two chips so they do not run together', () => {
    const { container } = render(
      <Segments
        segments={[chip, { kind: 'text', text: ' – ' }, chip]}
        storeId="s1"
        onNavigate={() => undefined}
      />
    );
    expect(container.textContent).toContain('–');
  });
});

it('a screen chip wraps inside its bubble: a chip that sticks out left a double blank line after it', () => {
  const { container } = render(
    <Segments segments={[chip]} storeId="s1" onNavigate={() => undefined} />
  );
  const classes = container.querySelector('a')!.className.split(' ');
  expect(classes).toEqual(
    expect.arrayContaining(['whitespace-normal', 'max-w-[calc(100%-0.25rem)]', 'min-h-11'])
  );
});
