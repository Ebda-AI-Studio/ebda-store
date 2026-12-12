// @vitest-environment jsdom
/**
 * Lost photos: two photos were chosen, texts were changed, Save was pressed while the upload still ran, and the product was
 * saved without them, silently. The widget now shows every chosen photo at once (with its progress), tells the page while it is
 * busy (so Save can wait or say so), keeps a failed photo visible with "Try again", and attaches a finished one to the values
 * as they are THEN (never older form state).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { MultiImageUpload } from '../../apps/admin/src/components/ImageUpload';

vi.mock('next-intl', () => {
  const t = Object.assign(
    (key: string, v?: Record<string, unknown>) => (v ? `${key} ${JSON.stringify(v)}` : key),
    { has: () => true }
  );
  return { useTranslations: () => t, useLocale: () => 'en' };
});
vi.mock('next/image', () => ({
  // eslint-disable-next-line @next/next/no-img-element
  default: (props: Record<string, unknown>) => <img alt="" {...props} />,
}));

type Held = { names: string[]; ok: () => void; fail: () => void };
const held: Held[] = [];
class HeldXhr {
  status = 0;
  responseText = '';
  timeout = 0;
  upload = { addEventListener: () => undefined };
  private l: Record<string, () => void> = {};
  addEventListener(type: string, fn: () => void) {
    this.l[type] = fn;
  }
  open() {}
  setRequestHeader() {}
  send(body: FormData) {
    const names = (body.getAll('files') as File[]).map(f => f.name);
    held.push({
      names,
      ok: () => {
        this.status = 200;
        this.responseText = JSON.stringify({
          success: true,
          data: { files: names.map(n => ({ url: `https://cdn/${n}` })) },
        });
        this.l.load?.();
      },
      fail: () => this.l.error?.(),
    });
  }
}

let latest: string[] = [];
let busyLog: boolean[] = [];
let failedLog: number[] = [];
const ctl = { disabled: false };
function Harness() {
  const [values, setValues] = useState<string[]>([]);
  latest = values;
  return (
    <MultiImageUpload
      values={values}
      onChange={setValues}
      storeId="s"
      onBusyChange={b => busyLog.push(b)}
      onFailedChange={n => failedLog.push(n)}
      disabled={ctl.disabled}
    />
  );
}
const file = (n: string) => new File([new Uint8Array([1])], n, { type: 'image/png' });
const choose = async (c: HTMLElement, ...names: string[]) => {
  const input = c.querySelector('input[type="file"]') as HTMLInputElement;
  await act(async () => {
    fireEvent.change(input, { target: { files: names.map(file) } });
  });
};

afterEach(() => {
  cleanup();
  held.length = 0;
  busyLog = [];
  failedLog = [];
  ctl.disabled = false;
  vi.unstubAllGlobals();
});

describe('MultiImageUpload pending photos', () => {
  it('shows every chosen photo at once and reports busy until all are stored', async () => {
    vi.stubGlobal('XMLHttpRequest', HeldXhr);
    const { container } = render(<Harness />);
    await choose(container, 'a.png', 'b.png');
    expect(screen.getAllByTestId('pending-photo')).toHaveLength(2);
    expect(busyLog.at(-1)).toBe(true);
    await act(async () => {
      held[0].ok();
      await new Promise(r => setTimeout(r, 0));
    });
    expect(latest).toEqual(['https://cdn/a.png']);
    expect(busyLog.at(-1)).toBe(true); // b is still running
    await act(async () => {
      held[1].ok();
      await new Promise(r => setTimeout(r, 0));
    });
    expect(latest).toEqual(['https://cdn/a.png', 'https://cdn/b.png']);
    expect(screen.queryAllByTestId('pending-photo')).toHaveLength(0);
    expect(busyLog.at(-1)).toBe(false);
  });

  it('a failed photo stays visible with Try again, and the retry attaches it', async () => {
    vi.stubGlobal('XMLHttpRequest', HeldXhr);
    const { container } = render(<Harness />);
    await choose(container, 'a.png');
    await act(async () => {
      held[0].fail();
      await new Promise(r => setTimeout(r, 0));
    });
    expect(screen.getByTestId('pending-photo')).toBeTruthy();
    expect(busyLog.at(-1)).toBe(false);
    expect(latest).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'retry' }));
    await act(async () => {});
    expect(held).toHaveLength(2);
    await act(async () => {
      held[1].ok();
      await new Promise(r => setTimeout(r, 0));
    });
    expect(latest).toEqual(['https://cdn/a.png']);
    expect(screen.queryAllByTestId('pending-photo')).toHaveLength(0);
  });

  it('tells the page how many photos failed (so Save can ask before leaving them out), and zero once dismissed', async () => {
    vi.stubGlobal('XMLHttpRequest', HeldXhr);
    const { container } = render(<Harness />);
    await choose(container, 'a.png');
    await act(async () => {
      held[0].fail();
      await new Promise(r => setTimeout(r, 0));
    });
    expect(failedLog.at(-1)).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: 'dismiss' }));
    expect(failedLog.at(-1)).toBe(0);
  });

  it('while a save runs the whole photo area is inert: nothing can be added, moved or removed', () => {
    ctl.disabled = true;
    const { container } = render(<Harness />);
    expect(container.firstElementChild!.hasAttribute('inert')).toBe(true);
    cleanup();
    ctl.disabled = false;
    const again = render(<Harness />);
    expect(again.container.firstElementChild!.hasAttribute('inert')).toBe(false);
  });
});
