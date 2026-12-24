import { describe, expect, it } from 'vitest';
import { HOME } from '../../apps/company/src/home-copy';
import { SERVICE_LINE_CONTENT } from '../../apps/company/src/service-lines-content';

// Row 3426 (ONE TRUE PROJECT): until a client agrees, the company site shows our own two products as the work and no made-up "for example".
describe('company site shows our own work, not invented examples', () => {
  it('carries no example sentence on a service', () => {
    const text = JSON.stringify([HOME, SERVICE_LINE_CONTENT]);
    expect(text).not.toMatch(/"ex(ample)?":/);
    expect(text).not.toMatch(/مثلًا:|For example:/);
  });
  it('names the two products as the work, in both languages', () => {
    expect(HOME.ar.workH).toContain('شغلنا');
    expect(HOME.en.workH).toContain('Our own work');
  });
});
