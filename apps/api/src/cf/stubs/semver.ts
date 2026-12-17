/**
 * Stand-in for `semver` on the API Worker (wrangler.jsonc alias block; plan docs/plans/2026-12-17-api-bundle-headroom.md).
 *
 * Why: the only importer in the bundle is `jsonwebtoken`, which asks three questions about the runtime's Node version at load time
 * (lib/psSupported.js, lib/asymmetricKeyDetailsSupported.js, lib/rsaPssKeyDetailsSupported.js) and nothing else. The real package
 * brought 47 files (30 KB raw, about 15 KB gzip) for that.
 *
 * Checked against: jsonwebtoken 9.0.3 and semver 7.8.6. `satisfies(version, range)` answers exactly those three ranges, the same
 * way semver does for them: a missing, unparseable or pre-release version is "no" (semver never matches a pre-release against a
 * range with no pre-release comparator). Any other range throws, so a new caller fails loudly instead of getting a wrong answer.
 * `tests/unit/ops/api-bundle-semver-stub.test.ts` compares this with the real semver over a table of versions, and fails when the
 * installed jsonwebtoken or semver version changes or jsonwebtoken starts using semver for anything else.
 */
const VERSION = /^v?(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;

const RANGES: Record<string, (major: number, minor: number) => boolean> = {
  '>=15.7.0': (major, minor) => major > 15 || (major === 15 && minor >= 7),
  '>=16.9.0': (major, minor) => major > 16 || (major === 16 && minor >= 9),
  // ^6.12.0 is >=6.12.0 <7.0.0
  '^6.12.0 || >=8.0.0': (major, minor) => (major === 6 && minor >= 12) || major >= 8,
};

export function satisfies(version: unknown, range: string): boolean {
  const test = RANGES[range];
  if (!test)
    throw new Error(
      `semver stand-in (apps/api/src/cf/stubs/semver.ts) does not know the range "${range}"`
    );
  if (typeof version !== 'string') return false;
  const m = VERSION.exec(version.trim());
  if (!m || m[4]) return false; // not a version, or a pre-release
  return test(Number(m[1]), Number(m[2]));
}

export default { satisfies };
