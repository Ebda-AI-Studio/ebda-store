/** COST-LIMITS-1216 (a): an access token's jti is `<userId>.<uuid>` so its denylist entry shares the user's AuthState shard. */
import { describe, expect, it } from 'vitest';
import jwt from 'jsonwebtoken';
import { signAccessToken, signRefreshToken } from '@api/services/session-tokens';
import { shardOf } from '@api/cf/auth-state-client';

const UID = '11111111-1111-4111-8111-111111111111';

describe('access token jti', () => {
  it('is `<userId>.<uuid>`, unique per token, and lands on the shard of the user token version', () => {
    const a = jwt.decode(
      signAccessToken({ userId: UID, email: 'a@b.c', role: 'customer' } as never)
    ) as { jti: string };
    const b = jwt.decode(
      signAccessToken({ userId: UID, email: 'a@b.c', role: 'customer' } as never)
    ) as { jti: string };
    expect(a.jti).toMatch(new RegExp(`^${UID}\\.[0-9a-f-]{36}$`));
    expect(a.jti).not.toBe(b.jti);
    expect(shardOf(`jti:deny:${a.jti}`)).toBe(shardOf(`user:tv:${UID}`));
  });
  it('a refresh token keeps its plain uuid jti', () => {
    const r = jwt.decode(
      signRefreshToken({ userId: UID, email: 'a@b.c', role: 'customer' } as never)
    ) as { jti: string };
    expect(r.jti).toMatch(/^[0-9a-f-]{36}$/);
  });
});
