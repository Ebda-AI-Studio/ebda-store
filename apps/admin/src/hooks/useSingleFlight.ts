import { useCallback, useRef } from 'react';

/**
 * One run at a time per key: a second press while the first request is still out does nothing and resolves to
 * `undefined`. For money, stock, order and message buttons that stay pressable while they work. A ref, so the second
 * press is refused even before React has drawn the first one.
 */
export function useSingleFlight() {
  const running = useRef(new Set<string>());
  return useCallback(async <T>(key: string, run: () => Promise<T>): Promise<T | undefined> => {
    if (running.current.has(key)) return undefined;
    running.current.add(key);
    try {
      return await run();
    } finally {
      running.current.delete(key);
    }
  }, []);
}
