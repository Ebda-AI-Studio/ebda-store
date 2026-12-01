// @vitest-environment jsdom
/**
 * PAGE-HEADER-BACK-1 (ebda-foundation design/components.md "Page header"): a page header has ONE back control and its
 * arrow is direction-aware. This fails if the TopBar renders both the breadcrumb back and the back icon button, if
 * the back arrow stops flipping with the direction, or if a page re-adds a hand-rolled left chevron / body back link.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

vi.mock('next/link', () => ({
  default: ({ href, children, ...r }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...r}>
      {children}
    </a>
  ),
}));
vi.mock('@/i18n/useT', () => ({ useT: () => (k: string) => k }));
vi.mock('../../NotificationBell', () => ({ NotificationBell: () => null }));
vi.mock('../LaunchReadinessChip', () => ({ LaunchReadinessChip: () => null }));
vi.mock('../../AdminLanguageSwitcher', () => ({ default: () => null }));
vi.mock('../../DocumentTitle', () => ({ DocumentTitle: () => null }));

import { TopBar } from '../TopBar';
import { PageBackControl } from '../PageBackControl';

afterEach(cleanup);

const base = {
  title: 'Billing',
  onOpenSidebar: () => {},
  onBack: () => {},
  viewStoreUrl: null,
};

function backControls(container: HTMLElement) {
  return container.querySelectorAll('[data-back-control]');
}

describe('page header: one back control', () => {
  it('a page with a parent shows the breadcrumb and NO back icon button', () => {
    const { container } = render(
      <TopBar {...base} showBackButton parent={{ label: 'Settings', href: '/stores/s/settings' }} />
    );
    const found = backControls(container);
    expect(found).toHaveLength(1);
    expect(found[0]!.getAttribute('data-back-control')).toBe('breadcrumb');
    expect(container.querySelectorAll('button[aria-label="goBack"]')).toHaveLength(0);
  });

  it('a page without a parent shows exactly one back icon button', () => {
    const { container } = render(<TopBar {...base} showBackButton />);
    const found = backControls(container);
    expect(found).toHaveLength(1);
    expect(found[0]!.getAttribute('data-back-control')).toBe('button');
  });

  it('the dashboard (no parent, no back) shows none', () => {
    const { container } = render(<TopBar {...base} showBackButton={false} />);
    expect(backControls(container)).toHaveLength(0);
  });

  it('the back arrow is direction-aware (points to the inline-start edge in RTL and LTR)', () => {
    for (const parent of [undefined, { label: 'Settings', href: '/s' }]) {
      const { container, unmount } = render(
        <PageBackControl parent={parent} showBackButton onBack={() => {}} goBackLabel="Back" />
      );
      const svg = container.querySelector('[data-back-control] svg')!;
      expect(svg.getAttribute('class')).toContain('rtl:rotate-180');
      // the LTR base glyph points left (head at x=5), flipped by rtl:rotate-180
      expect(svg.querySelector('path')!.getAttribute('d')).toBe('M19 12H5m0 0l6-6m-6 6l6 6');
      unmount();
    }
  });

  it('the header row grows with its content (min-h, never a fixed h-14/h-16 that clips the breadcrumb)', () => {
    const src = readFileSync(path.join(__dirname, '../TopBar.tsx'), 'utf8');
    expect(src).toContain('min-h-14');
    expect(src).not.toMatch(/flex h-14 items-center justify-between/);
  });
});

/** Source guard: no page re-adds its own left chevron or a body back link next to the header's one. */
describe('no hand-rolled back chevron in admin pages', () => {
  const root = path.join(__dirname, '../../../app');
  const files: string[] = [];
  (function walk(dir: string) {
    for (const name of readdirSync(dir)) {
      const p = path.join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.tsx$/.test(name) && !/\.test\./.test(name)) files.push(p);
    }
  })(root);

  it('src/app has no raw left-chevron path (use AdminLayout parent or ArrowStart)', () => {
    const offenders = files.filter(f => readFileSync(f, 'utf8').includes('d="M15 19l-7-7 7-7"'));
    expect(offenders.map(f => path.relative(root, f))).toEqual([]);
  });

  it('src/app has no "← back" text glyph link', () => {
    const offenders = files.filter(f =>
      /(←\s*\$\{tc?\('back'\)\}|\$\{tc?\('back'\)\}\s*←)/.test(readFileSync(f, 'utf8'))
    );
    expect(offenders.map(f => path.relative(root, f))).toEqual([]);
  });
});
