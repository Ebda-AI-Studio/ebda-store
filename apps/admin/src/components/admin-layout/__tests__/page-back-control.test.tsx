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

  it('the subtitle is kept on every width, clamped to ONE line, full text in the title attribute', () => {
    const long = 'A long subtitle that explains the page to a self-service merchant. '.repeat(4);
    const { container } = render(
      <TopBar
        {...base}
        showBackButton
        subtitle={long}
        parent={{ label: 'Settings', href: '/stores/s/settings' }}
      />
    );
    const sub = container.querySelector('[data-header-subtitle]')!;
    expect(sub.textContent).toBe(long);
    expect(sub.getAttribute('title')).toBe(long);
    const cls = sub.getAttribute('class') ?? '';
    expect(cls).toContain('line-clamp-1');
    expect(cls).not.toMatch(/(^|\s)hidden(\s|$)/); // not hidden on phones
    expect(cls).not.toMatch(/line-clamp-[2-9]/);
  });

  it('breadcrumb + title + subtitle fit the ~80 px budget with no clipping (explicit line heights)', () => {
    const { container } = render(
      <TopBar
        {...base}
        showBackButton
        subtitle="sub"
        parent={{ label: 'Settings', href: '/stores/s/settings' }}
      />
    );
    const px = (cls: string, re: RegExp, table: Record<string, number>) => {
      const m = cls.match(re);
      expect(m, `${cls} must set an explicit line height`).toBeTruthy();
      return table[m![1]!]!;
    };
    const lh = { '4': 16, '5': 20, '6': 24, '7': 28 };
    const crumb = container.querySelector('[data-back-control="breadcrumb"]')!;
    const title = container.querySelector('h1, p.truncate')!;
    const sub = container.querySelector('[data-header-subtitle]')!;
    const crumbH = 16; // text-xs
    const titleH = px(title.getAttribute('class')!, /leading-(\d)/, lh);
    const subH = px(sub.getAttribute('class')!, /leading-(\d)/, lh);
    expect(title.getAttribute('class')).toContain('mt-0.5'); // breadcrumb -> title 2 px
    expect(sub.getAttribute('class')).toContain('mt-0.5'); // title -> subtitle 2 px
    expect(crumb.className).toContain('text-xs');
    const row = container.querySelector('header > div')!.getAttribute('class')!;
    expect(row).toContain('py-1'); // 8 px of row padding
    expect(crumbH + 2 + titleH + 2 + subH + 8).toBeLessThanOrEqual(80);
  });

  it('keeps the 44 px back target (hit area is 4 + 16 + 24 = 44 px tall)', () => {
    const { container } = render(
      <PageBackControl
        parent={{ label: 'Settings', href: '/s' }}
        showBackButton={false}
        onBack={() => {}}
        goBackLabel="Back"
      />
    );
    const cls = container.querySelector('a')!.className;
    expect(cls).toContain('after:-top-1'); // 4 px up to the header's top edge
    expect(cls).toContain('after:-bottom-6'); // 4 + 16 + 24 = 44 px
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
