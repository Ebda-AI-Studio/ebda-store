import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import * as stub from '../../../apps/api/src/cf/stubs/semver';

// Plan docs/plans/2026-12-17-api-bundle-headroom.md: wrangler.jsonc aliases `semver` to a stand-in that only answers the three
// questions jsonwebtoken asks. This pins the wiring, that the answers equal the real semver's, and that the facts the stand-in
// relies on (versions checked, the only call sites) are still true. That worker.js itself carries no semver is enforced on the
// real build by BANNED_BUNDLE_INPUTS (scripts/ci/worker-startup-budget.mjs). The sign/verify behaviour with the stand-in is
// tests/unit/jwt-behaviour.test.ts.
const ROOT = join(__dirname, '../../..');
const require_ = createRequire(import.meta.url);
const real = require_('semver') as { satisfies: (v: unknown, r: string) => boolean };

const RANGES = ['>=15.7.0', '>=16.9.0', '^6.12.0 || >=8.0.0'];
const VERSIONS: unknown[] = [
  'v22.14.0',
  'v24.0.0',
  'v20.19.1',
  'v18.20.4',
  'v16.9.0',
  'v16.8.9',
  'v16.0.0',
  'v15.7.0',
  'v15.6.9',
  'v15.0.0',
  'v14.21.3',
  'v12.22.12',
  'v10.24.1',
  'v8.0.0',
  'v7.99.99',
  'v7.0.0',
  'v6.12.0',
  'v6.11.9',
  'v6.99.0',
  'v5.12.0',
  '22.14.0',
  '=v22.0.0',
  '  v22.14.0 ',
  'v22.14.0+build.5',
  'v22.14.0-nightly20260101',
  'v23.0.0-rc.1',
  'v22',
  'v22.14',
  'garbage',
  '',
  undefined,
  null, // process.version is a string or absent; the real semver throws on other types, so they are not in the table
  'v99999999999.0.0',
];

describe('the semver stand-in for the API Worker', () => {
  it('wrangler.jsonc aliases exactly `semver` to it, and the file exists', () => {
    const wrangler = readFileSync(join(ROOT, 'apps/api/wrangler.jsonc'), 'utf8');
    expect(wrangler).toMatch(/"semver":\s*"\.\/src\/cf\/stubs\/semver\.ts"/);
    expect(existsSync(join(ROOT, 'apps/api/src/cf/stubs/semver.ts'))).toBe(true);
  });

  it.each(RANGES)(
    'answers "%s" exactly as the real semver does, over a table of versions',
    range => {
      for (const v of VERSIONS)
        expect(stub.satisfies(v, range), `${String(v)} ${range}`).toBe(real.satisfies(v, range));
    }
  );

  it('throws, naming the file, for a range nobody asked about before', () => {
    expect(() => stub.satisfies('v22.0.0', '>=1.0.0')).toThrow(/semver\.ts.*>=1\.0\.0/);
  });

  it('was checked against the versions installed now: a new jsonwebtoken or semver must be looked at again', () => {
    const version = (p: string) =>
      JSON.parse(readFileSync(join(ROOT, 'node_modules', p, 'package.json'), 'utf8')).version;
    expect({ jsonwebtoken: version('jsonwebtoken'), semver: version('semver') }).toEqual({
      jsonwebtoken: '9.0.3',
      semver: '7.8.6',
    });
  });

  it('jsonwebtoken uses semver in exactly three places, each `satisfies(process.version, <one of the three ranges>)`', () => {
    const dir = join(ROOT, 'node_modules/jsonwebtoken');
    const files = [
      ...readdirSync(dir)
        .filter(f => f.endsWith('.js'))
        .map(f => join(dir, f)),
      ...readdirSync(join(dir, 'lib'))
        .filter(f => f.endsWith('.js'))
        .map(f => join(dir, 'lib', f)),
    ];
    const uses: Array<{ file: string; ranges: string[] }> = [];
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      if (!/semver/.test(text)) continue;
      uses.push({
        file: f.slice(dir.length + 1),
        ranges: [...text.matchAll(/semver\.satisfies\(process\.version, '([^']+)'\)/g)].map(
          m => m[1]!
        ),
      });
      // every mention of semver is the require or one of those calls: nothing else (semver.gt, new SemVer, ...)
      const other = text
        .replace(/require\('semver'\)/g, '')
        .replace(/semver\.satisfies\(process\.version, '[^']+'\)/g, '')
        .replace(/\b(var|const) semver =\s*;?/g, '');
      expect(other, f).not.toMatch(/semver/);
    }
    expect(uses.map(u => u.file).sort()).toEqual([
      'lib/asymmetricKeyDetailsSupported.js',
      'lib/psSupported.js',
      'lib/rsaPssKeyDetailsSupported.js',
    ]);
    expect(uses.flatMap(u => u.ranges).sort()).toEqual([...RANGES].sort());
  });
});
