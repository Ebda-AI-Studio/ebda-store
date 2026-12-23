// @vitest-environment jsdom
/**
 * The return drawer's buttons stay pressable while the request runs, so a second press sent the same approve, or opened the
 * refund choice again and sent a second refund request. One return takes one action at a time.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

vi.mock('next-intl', () => {
  const t = Object.assign((key: string) => key, { has: () => true });
  return { useTranslations: () => t, useLocale: () => 'en' };
});
vi.mock('@ebda/ui', () => ({
  useToast: () => ({ error: vi.fn(), success: vi.fn(), addToast: vi.fn() }),
}));

const answers: Array<(v: unknown) => void> = [];
const apiPost = vi.fn((..._: unknown[]) => new Promise(resolve => answers.push(resolve)));
vi.mock('../../../../../lib/api', () => ({
  apiGet: () => Promise.resolve({ data: null, error: null }),
  apiPost: (...a: unknown[]) => apiPost(...a),
}));

import { useReturns } from './useReturns';

const requestRefundMethod = vi.fn().mockResolvedValue('original');
const setup = () =>
  renderHook(() =>
    useReturns({
      storeId: 's1',
      requestRejectReason: vi.fn().mockResolvedValue('damaged'),
      requestRefundMethod,
    })
  ).result;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  answers.length = 0;
});

describe('one action at a time on a return', () => {
  for (const action of ['approve', 'reject', 'cancel', 'markReceived', 'complete'] as const) {
    it(`${action}: a second press while the first runs sends nothing`, async () => {
      const hook = setup();
      let second: boolean | undefined;
      await act(async () => {
        void hook.current[action]('r1');
        void hook.current[action]('r1').then(ok => (second = ok));
      });
      expect(apiPost).toHaveBeenCalledTimes(1);
      expect(second).toBe(false);
      // the refund choice is not asked again either
      if (action === 'complete') expect(requestRefundMethod).toHaveBeenCalledTimes(1);
    });
  }

  it('works again once the answer is in, and another return is not held', async () => {
    const hook = setup();
    await act(async () => {
      void hook.current.approve('r1');
      void hook.current.approve('r2');
    });
    expect(apiPost).toHaveBeenCalledTimes(2);
    await act(async () => answers[0]({ data: null, error: { code: 'X' } }));
    await act(async () => {
      void hook.current.approve('r1');
    });
    expect(apiPost).toHaveBeenCalledTimes(3);
  });
});
