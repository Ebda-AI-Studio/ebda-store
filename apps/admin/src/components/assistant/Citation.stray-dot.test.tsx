// @vitest-environment jsdom
/** Register 3513: a lone "." after a «Show me where» chip is not drawn as a line of its own. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import React from 'react';

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('@/components/ui/Button', () => ({ buttonVariants: () => 'btn' }));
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
