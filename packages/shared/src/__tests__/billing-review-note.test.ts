import { describe, expect, it } from 'vitest';
import { localizedReviewNote } from '../billing-review-note';

describe('localizedReviewNote', () => {
  it('maps the two known notes, whatever the case, trailing dots or edge whitespace', () => {
    expect(localizedReviewNote(' Rejected by owner. ', 'en')).toBe(
      'The Ebda Store team rejected it after review'
    );
    expect(localizedReviewNote('rejected by owner...  \t', 'ar')).toContain('رفضه بعد المراجعة');
    expect(localizedReviewNote('early downgrade payment.', 'ar')).toBe(
      'دفعة تخفيض الباقة قبل موعدها'
    );
    expect(localizedReviewNote('early downgrade payment', 'en')).toBe('early downgrade payment');
  });

  it('shows any other note as typed, and keeps the empty value empty', () => {
    expect(localizedReviewNote('blurry receipt', 'en')).toBe('blurry receipt');
    expect(localizedReviewNote(null, 'ar')).toBeNull();
    expect(localizedReviewNote('', 'ar')).toBe('');
  });

  it('a very long note of tabs and spaces followed by a letter comes back as typed (judged by the result, not by a clock)', () => {
    const long = `rejected by owner${' \t'.repeat(200_000)}x`;
    expect(localizedReviewNote(long, 'en')).toBe(long);
    const dots = `.${' '.repeat(300_000)}a`;
    expect(localizedReviewNote(dots, 'en')).toBe(dots);
  });

  it('a long run of trailing whitespace after a known note still maps it', () => {
    expect(localizedReviewNote(`rejected by owner${' \t.'.repeat(100_000)}`, 'en')).toBe(
      'The Ebda Store team rejected it after review'
    );
  });
});
