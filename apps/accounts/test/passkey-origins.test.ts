import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { ceremonyOrigin, PasskeyError } from '../src/passkeys';

/**
 * `env` carries PASSKEY_ORIGINS as wrangler.jsonc deploys it (the other tests use two pages on purpose, to prove that a passkey is
 * bound to its host). A passkey works only on the host it was made on, so only the store page may make or ask for one.
 */
describe('the pages that may run a passkey step, as deployed', () => {
  it('the store page may', () => {
    expect(ceremonyOrigin(env, 'https://store.ebda.app').rpId).toBe('store.ebda.app');
  });

  it.each([
    'https://orders.ebda.app',
    'https://accounts.ebda.app',
    'https://chat.ebda.app',
    'https://store.ebda.app.example.com',
    null,
  ])('%s may not', origin => {
    expect(() => ceremonyOrigin(env, origin)).toThrow(PasskeyError);
  });
});
