// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useSingleFlight } from './useSingleFlight';

afterEach(cleanup);

describe('useSingleFlight', () => {
  it('a double click during a slow first step runs once, and busy is on from the first click', async () => {
    let finish!: () => void;
    const work = vi.fn(() => new Promise<string>(r => (finish = () => r('done'))));
    const { result } = renderHook(() => useSingleFlight(work));
    let a!: Promise<string>;
    let b!: Promise<string>;
    act(() => {
      a = result.current.run();
      b = result.current.run(); // the second click, before anything finished
    });
    expect(work).toHaveBeenCalledTimes(1);
    expect(result.current.busy).toBe(true);
    await act(async () => {
      finish();
      await a;
    });
    expect(await b).toBe('done');
    expect(result.current.busy).toBe(false);
    act(() => void result.current.run()); // a later click works again
    expect(work).toHaveBeenCalledTimes(2);
  });

  it('the editor Publish button runs through it and is disabled by it', () => {
    const src = readFileSync(join(__dirname, '../_components/BuilderEditor.tsx'), 'utf8');
    expect(src).toMatch(/useSingleFlight\(/);
    expect(src).toMatch(/disabled=\{b\.publishing \|\| publishFlight\.busy/);
    expect(src).toMatch(/onClick=\{\(\) => void publishFlight\.run\(\)\}/);
  });
});
