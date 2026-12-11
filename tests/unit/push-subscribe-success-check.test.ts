import { describe, it, expect, vi } from 'vitest';
import { saveSubscription } from '@web/lib/push-subscribe';

const sub = { toJSON: () => ({ endpoint: 'e' }) };

describe('saveSubscription', () => {
  it('remembers "subscribed" only after a good answer', async () => {
    const remember = vi.fn();
    const post = vi.fn(async () => ({ success: true }));
    expect(await saveSubscription('s1', sub, post, remember)).toBe(true);
    expect(post).toHaveBeenCalledWith('/public/s1/push/subscribe', { endpoint: 'e' });
    expect(remember).toHaveBeenCalledOnce();
  });

  it('a failed save is not remembered, so the prompt can ask again', async () => {
    const remember = vi.fn();
    expect(await saveSubscription('s1', sub, async () => ({ success: false }), remember)).toBe(
      false
    );
    expect(remember).not.toHaveBeenCalled();
  });
});
