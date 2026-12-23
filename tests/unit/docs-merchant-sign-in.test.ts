import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The developer docs must send merchants to the account service, not to the shopper login route.
const page = (p: string) => readFileSync(join(__dirname, '../../apps/docs/content', p), 'utf8');

describe('developer docs: merchant sign-in', () => {
  it.each(['authentication.mdx', 'ar/authentication.mdx'])('%s describes today’s path', file => {
    const text = page(file);
    expect(text).toContain('accounts.ebda.app');
    expect(text).toContain('/api/v1/auth/session');
    expect(text).toContain('USE_IDENTITY_SERVICE');
  });

  it('the login route the pages describe still refuses merchants', () => {
    const service = readFileSync(
      join(__dirname, '../../apps/api/src/services/auth.service.ts'),
      'utf8'
    );
    expect(service).toContain('USE_IDENTITY_SERVICE');
  });
});
