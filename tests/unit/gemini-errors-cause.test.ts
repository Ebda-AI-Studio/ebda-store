/**
 * EBDA-API-28: a provider failure that becomes a 502 keeps WHY it failed (error name + HTTP status) as the error's `cause`
 * for the logs and Sentry, and nothing else: no message (URL, quota id, prompt, key). The merchant's answer is unchanged.
 */
import { describe, it, expect, vi } from 'vitest';

const log = vi.hoisted(() => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('@api/lib/logger', () => ({ default: log }));

import { rethrowAsAppError, safeProviderCause } from '@api/lib/ai/gemini-errors';
import { AppError, errorHandler } from '@api/middleware/error-handler';

const SECRET = 'https://generativelanguage.example/v1?key=AIzaSECRETKEY prompt: the customer list';

function providerError(name: string, status: number | undefined, message = SECRET) {
  return Object.assign(new Error(message), { name, status });
}
function caught(fn: () => never): AppError {
  try {
    fn();
  } catch (e) {
    return e as AppError;
  }
  throw new Error('did not throw');
}

describe('rethrowAsAppError keeps a safe cause', () => {
  it('a 503 from the provider: AI_UPSTREAM_ERROR with cause = name + status, no message text', () => {
    const e = caught(() =>
      rethrowAsAppError(providerError('GoogleGenerativeAIFetchError', 503), 'AI call failed')
    );
    expect(e).toBeInstanceOf(AppError);
    expect(e.code).toBe('AI_UPSTREAM_ERROR');
    expect(e.statusCode).toBe(502);
    expect(e.message).toBe('AI call failed');
    const cause = e.cause as Error;
    expect(cause.name).toBe('GoogleGenerativeAIFetchError');
    expect(cause.message).toBe('HTTP 503');
    const everything = [cause.name, cause.message, cause.stack, JSON.stringify(cause)].join('\n');
    expect(everything).not.toContain('AIza');
    expect(everything).not.toContain('prompt');
    expect(everything).not.toContain('generativelanguage');
  });

  it('a timeout or network failure has no status: the name says what it was', () => {
    const e = caught(() =>
      rethrowAsAppError(providerError('TimeoutError', undefined), 'AI call failed')
    );
    expect((e.cause as Error).name).toBe('TimeoutError');
    expect((e.cause as Error).message).toBe('no HTTP status');
  });

  it('a name that is not a plain token is replaced, a bad status is dropped', () => {
    const c = safeProviderCause({ name: 'Boom key=AIzaX', status: 'oops' });
    expect(c.name).toBe('UnknownError');
    expect(c.message).toBe('no HTTP status');
    expect(safeProviderCause(null).name).toBe('UnknownError');
  });

  it('429, 401 and 400 keep their own codes; an AppError passes through unchanged', () => {
    expect(caught(() => rethrowAsAppError(providerError('E', 429), 'x')).code).toBe(
      'AI_QUOTA_EXCEEDED'
    );
    expect(caught(() => rethrowAsAppError(providerError('E', 401), 'x')).code).toBe(
      'AI_NOT_CONFIGURED'
    );
    expect(caught(() => rethrowAsAppError(providerError('E', 400, 'bad shape'), 'x')).code).toBe(
      'AI_BAD_REQUEST'
    );
    const own = new AppError(429, 'AI_QUOTA_EXCEEDED', 'daily');
    expect(caught(() => rethrowAsAppError(own, 'x'))).toBe(own);
  });

  it('the HTTP answer is the same as before: code + message, never the cause', () => {
    const e = caught(() =>
      rethrowAsAppError(providerError('GoogleGenerativeAIFetchError', 503), 'AI call failed')
    );
    let status = 0;
    let body: unknown;
    const res = {
      headersSent: false,
      status(s: number) {
        status = s;
        return this;
      },
      json(b: unknown) {
        body = b;
        return this;
      },
    };
    errorHandler(
      e,
      { originalUrl: '/x', method: 'POST', headers: {} } as never,
      res as never,
      vi.fn()
    );
    expect(status).toBe(502);
    expect(JSON.parse(JSON.stringify(body))).toEqual({
      success: false,
      error: { code: 'AI_UPSTREAM_ERROR', message: 'AI call failed' },
    });
    expect(JSON.stringify(body)).not.toMatch(/cause|HTTP 503|GoogleGenerativeAIFetchError/);
  });
});
