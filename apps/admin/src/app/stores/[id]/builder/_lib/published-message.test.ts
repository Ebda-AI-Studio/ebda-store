import { describe, expect, it } from 'vitest';
import { publishedMessageKey } from './published-message';

describe('the message after publishing in the editor', () => {
  it('an open shop shows the new page now', () => {
    expect(publishedMessageKey('active')).toBe('published');
  });
  it('a closed or suspended shop shows it once the shop is open; unknown claims nothing', () => {
    expect(publishedMessageKey('inactive')).toBe('publishedClosed');
    expect(publishedMessageKey('suspended')).toBe('publishedClosed');
    expect(publishedMessageKey(undefined)).toBe('publishedClosed');
  });
});
