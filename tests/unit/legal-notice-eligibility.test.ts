/**
 * The ONE eligibility rule behind the policy-change banner AND "Got it" (Ruling LEGAL-4, A6):
 * a document's current version is noticeable only when it is MATERIAL and SENT. Imported from
 * `@ebda/shared/legal` (the SOURCE, not the built dist) so `npm run test:defence-mutations`
 * sees a mutation of it (entry consent-legal-ack-material-only). The HTTP twin is the I3 case
 * in tests/unit/legal-notices-on-d1.test.ts.
 */
import { describe, it, expect } from 'vitest';
import {
  LEGAL_POLICIES,
  computePendingNotices,
  isNoticeable,
  noticeableVersions,
  type LegalPolicies,
} from '@ebda/shared/legal';

const sentPrivacy = [{ docKey: 'privacy', version: '1.0' }];

describe('legal notice eligibility (material AND sent)', () => {
  it('a SENT but non-material current version is not noticeable, not ackable, not pending', () => {
    const cur = LEGAL_POLICIES.privacy.history[0];
    expect(cur.material).toBe(false);
    expect(isNoticeable(cur, 'privacy', sentPrivacy)).toBe(false);
    expect(noticeableVersions(LEGAL_POLICIES, sentPrivacy)).toEqual([]);
    expect(computePendingNotices(LEGAL_POLICIES, sentPrivacy, [])).toEqual([]);
  });

  it('the same version marked material and sent IS noticeable (the rule is not just "never")', () => {
    const material: LegalPolicies = {
      ...LEGAL_POLICIES,
      privacy: { history: [{ ...LEGAL_POLICIES.privacy.history[0], material: true }] },
    };
    expect(noticeableVersions(material, sentPrivacy)).toEqual([
      { docKey: 'privacy', version: '1.0' },
    ]);
    expect(noticeableVersions(material, [])).toEqual([]);
  });
});

describe('a minor correction after a sent material version (LEGAL-NOTICE-MATERIAL-1)', () => {
  const entry = (version: string, material: boolean) => ({
    version,
    publishedAt: '2026-12-07',
    effectiveAt: '2026-12-07',
    material,
    feeChange: false,
    summary: { ar: version, en: version },
  });
  const pol = (...h: ReturnType<typeof entry>[]): LegalPolicies => ({
    ...LEGAL_POLICIES,
    terms: { history: h },
  });
  const ref = (...vs: string[]) => vs.map(version => ({ docKey: 'terms', version }));
  it('material 1.1 then minor 1.2: still owed until 1.1 (or later) is accepted', () => {
    const p = pol(entry('1.0', false), entry('1.1', true), entry('1.2', false));
    expect(noticeableVersions(p, ref('1.1'))).toEqual([{ docKey: 'terms', version: '1.1' }]);
    expect(computePendingNotices(p, ref('1.1'), ref('1.0')).map(n => n.version)).toEqual(['1.1']);
    expect(computePendingNotices(p, ref('1.1'), ref('1.1'))).toEqual([]);
    expect(computePendingNotices(p, ref('1.1'), ref('1.2'))).toEqual([]); // signed up on the minor one
  });
  it('minor 1.1 then material 1.2: owed to someone who accepted only 1.1', () => {
    const p = pol(entry('1.0', false), entry('1.1', false), entry('1.2', true));
    expect(computePendingNotices(p, ref('1.2'), ref('1.1')).map(n => n.version)).toEqual(['1.2']);
  });
});

describe('maskIp (super-admin acceptance evidence, I6)', () => {
  it('keeps the network, never the host', async () => {
    const { maskIp } = await import('@api/lib/pii-mask');
    expect(maskIp('203.0.113.45')).toBe('203.0.113.*');
    expect(maskIp('::ffff:203.0.113.45')).toBe('203.0.113.*');
    expect(maskIp('2001:db8:1:2:3:4:5:6')).toBe('2001:db8:1:2:*');
    expect(maskIp('garbage')).toBe('*');
    expect(maskIp('')).toBeNull();
    expect(maskIp(null)).toBeNull();
  });
});

describe('baseline acceptance (Ruling CONSENT-ADMIN-1)', () => {
  it('baselineDocs asks only for the listed documents the party has no record of', () => {
    const out = computePendingNotices(LEGAL_POLICIES, [], [], {
      baselineDocs: ['privacy', 'acceptableUse'],
    });
    expect(out.map(n => n.docKey).sort()).toEqual(['acceptableUse', 'privacy']);
  });

  it('wiring: the owner modal reads Terms + Privacy, staff see privacy + acceptable use (fails if cut)', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('apps/api/src/services/legal-notice.service.ts', 'utf8');
    expect(src).toMatch(/CONSENT_DOCS: readonly LegalDocKey\[\] = \['terms', 'privacy'\]/);
    expect(src).toMatch(
      /STAFF_NOTICE_DOCS: readonly LegalDocKey\[\] = \['privacy', 'acceptableUse'\]/
    );
    expect(src).toMatch(/CONSENT_DOCS\.map\(docKey =>[\s\S]*'notice_ack'/);
  });
});
