// Stand-ins for the app shell only (language, store, price, button, fetch client). The card and the uploader are the REAL files.
import type { ButtonHTMLAttributes } from 'react';

export const useLanguage = () => ({
  language: 'ar' as const,
  isRtl: true,
  t: (_en: string, ar: string) => ar,
});
export const useStore = () => ({ store: { timezone: 'Africa/Cairo', theme: {} } });
export const useLocalePrice = () => (n: number) => `${(n / 100).toLocaleString('en-US')} ج.م`;
export const Button = (
  p: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }
) => {
  const { variant: _v, size: _s, ...rest } = p;
  return <button {...rest} />;
};

type R = { success: boolean; data?: any; error?: { code?: string } };
async function call(method: string, url: string, body?: BodyInit): Promise<R> {
  const res = await fetch(`/api/v1${url}`, {
    method,
    body,
    headers: body instanceof FormData ? {} : { 'content-type': 'application/json' },
  });
  const json = await res.json().catch(() => ({}));
  return res.ok ? json : { success: false, error: json?.error ?? { code: 'RATE_LIMITED' } };
}
export const api = {
  get: (u: string) => call('GET', u),
  post: (u: string, d: unknown) => call('POST', u, JSON.stringify(d)),
  postForm: (u: string, f: FormData) => call('POST', u, f),
};
