// @vitest-environment node
/**
 * The storefront Worker renders with an EMPTY `posthog-js` (apps/web/src/lib/posthog-worker-stub.ts). A server render that
 * touches the library would break every page, so the real provider is rendered here the way the Worker does it.
 */
import { describe, it, expect, vi } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

vi.mock('posthog-js', () => import('../../apps/web/src/lib/posthog-worker-stub'));
vi.mock('../../apps/web/src/contexts/ConsentContext', () => ({
  useConsent: () => ({ consent: { marketing: true } }),
}));

import { PostHogProvider, captureEvent } from '../../apps/web/src/components/PostHogProvider';

const SRC = path.resolve(__dirname, '../../apps/web/src');

describe('the Worker renders without posthog-js', () => {
  it('the provider renders its children, also for a visitor who accepted analytics', () => {
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', 'test');
    expect(renderToString(createElement(PostHogProvider, null, 'page'))).toBe('page');
    expect(() => captureEvent('x')).not.toThrow();
    vi.unstubAllEnvs();
  });

  it('only the provider imports the library, so nothing else can meet the stand-in on the server', () => {
    const users = (readdirSync(SRC, { recursive: true }) as string[]).filter(
      f =>
        /\.tsx?$/.test(f) &&
        !/\.test\.tsx?$/.test(f) &&
        /(from|import\()\s*'posthog-js/.test(readFileSync(path.join(SRC, f), 'utf8'))
    );
    expect(users).toEqual(['components/PostHogProvider.tsx']);
  });
});
