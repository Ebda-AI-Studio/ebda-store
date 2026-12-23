import { useCallback, useEffect, useRef, useState } from 'react';
import { apiGet } from '@/lib/api';

/**
 * One GET that cannot be mistaken for "nothing there": `apiGet` returns a failure instead of throwing, so a screen that reads
 * only `data` draws an empty list. Show `loadError` with `retry`. A null url loads nothing.
 */
export function useLoad<T>(url: string | null, onData: (data: T | null) => void) {
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(onData);
  useEffect(() => {
    latest.current = onData;
  });

  useEffect(() => {
    setLoadError(null);
    if (!url) return;
    let live = true;
    void apiGet<T>(url).then(({ data, error }) => {
      if (!live) return;
      if (error) setLoadError(error.message);
      else latest.current(data);
    });
    return () => {
      live = false;
    };
  }, [url, attempt]);

  const retry = useCallback(() => setAttempt(n => n + 1), []);
  return { loadError, retry };
}
