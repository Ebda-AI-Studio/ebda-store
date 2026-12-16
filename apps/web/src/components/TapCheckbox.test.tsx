// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { TapCheckbox } from './TapCheckbox';

afterEach(cleanup);

describe('TapCheckbox (row 738: the checkbox itself is a 44 px target)', () => {
  it('the real input fills a 44 px square; the drawn box is 24 px and follows the input', () => {
    const onChange = vi.fn();
    const { container } = render(<TapCheckbox checked={false} onChange={onChange} />);
    const wrap = container.querySelector('[data-tap-checkbox]')!;
    expect(wrap.className).toMatch(/\bh-11\b/);
    expect(wrap.className).toMatch(/\bw-11\b/);
    const input = container.querySelector('input[type="checkbox"]')!;
    expect(input.className).toMatch(/\binset-0\b/);
    expect(input.className).toMatch(/\bh-full\b/);
    expect(input.className).toMatch(/\bw-full\b/);
    expect(input.className).toMatch(/\bpeer\b/);
    fireEvent.click(input);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(wrap.querySelector('span[aria-hidden]')!.className).toContain('peer-checked:bg-primary');
  });

  it('passes disabled and required to the input', () => {
    const { container } = render(
      <TapCheckbox checked disabled required onChange={() => {}} className="-ms-2.5" />
    );
    const input = container.querySelector('input')! as HTMLInputElement;
    expect(input.disabled).toBe(true);
    expect(input.required).toBe(true);
    expect(container.querySelector('[data-tap-checkbox]')!.className).toContain('-ms-2.5');
  });
});

// A plain checkbox under 44 px is what the verifier found on the checkout: no shopper page may bring one back.
describe('no shopper checkbox is a bare small <input type="checkbox">', () => {
  const root = join(__dirname, '../app');
  const files: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.tsx$/.test(n) && !/\.test\./.test(n)) files.push(p);
    }
  };
  for (const dir of ['checkout', 'account']) walk(join(root, dir));

  it('checkout and account pages use TapCheckbox', () => {
    expect(files.length).toBeGreaterThan(5);
    const bad = files.filter(f => /type="checkbox"/.test(readFileSync(f, 'utf8')));
    expect(bad.map(f => f.replace(root, ''))).toEqual([]);
  });
});
