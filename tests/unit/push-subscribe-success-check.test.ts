import { describe, it, expect, vi } from 'vitest';
import { saveSubscription, PUSH_SUBSCRIBED_KEY } from '@web/lib/push-subscribe';

const sub = { toJSON: () => ({ endpoint: 'e' }) };

describe('saveSubscription', () => {
  it('remembers "subscribed" only after a good answer', async () => {
    const storage = { setItem: vi.fn() };
    const post = vi.fn(async () => ({ success: true }));
    expect(await saveSubscription('s1', sub, post, storage)).toBe(true);
    expect(post).toHaveBeenCalledWith('/public/s1/push/subscribe', { endpoint: 'e' });
    expect(storage.setItem).toHaveBeenCalledWith(PUSH_SUBSCRIBED_KEY, '1');
  });

  it('a failed save is not remembered, so the prompt can ask again', async () => {
    const storage = { setItem: vi.fn() };
    expect(await saveSubscription('s1', sub, async () => ({ success: false }), storage)).toBe(
      false
    );
    expect(storage.setItem).not.toHaveBeenCalled();
  });
});
