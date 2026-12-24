// @repo-wide-guard
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * Row 4209 (decision CLOSE-ACCOUNT-WAIT-1223): a shop is deleted only through its own deletion, which waits 14 days
 * (store-deletion.service.ts), or by our super admin. Closing an account erases the login only. A new caller of anything that
 * deletes or erases a shop fails here: add it only after checking that it cannot run without that wait.
 */
const ROOT = join(__dirname, '..', '..');
const SRC = 'apps/api/src';

const walk = (dir: string, out: string[] = []): string[] => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== 'node_modules') walk(p, out);
    } else if (p.endsWith('.ts') && !p.endsWith('.test.ts') && !p.endsWith('.d.ts')) out.push(p);
  }
  return out;
};
const sources = (): Array<[string, string]> =>
  walk(join(ROOT, SRC)).map(f => [relative(ROOT, f), readFileSync(f, 'utf8')]);

const PINNED: Array<{ what: string; use: RegExp; files: string[] }> = [
  {
    what: 'StoreService.delete (the owner job, and super admin DELETE /stores/:id)',
    use: /\bStoreService\.delete\(/,
    files: [`${SRC}/routes/store.routes.ts`, `${SRC}/services/store-deletion.wiring.ts`],
  },
  {
    what: 'storeErasureDeps',
    use: /\bstoreErasureDeps\(/,
    files: [`${SRC}/services/store-deletion.wiring.ts`, `${SRC}/services/store.service.ts`],
  },
  {
    what: 'anonymiseDeletedStore',
    use: /\banonymiseDeletedStore\(/,
    files: [`${SRC}/services/store-deletion.wiring.ts`, `${SRC}/services/store.service.ts`],
  },
  {
    what: 'runErasure',
    use: /\brunErasure\b/,
    files: [`${SRC}/services/account-closure.service.ts`],
  },
];

/** The files that use `use` on a code line; comment lines and the declaration itself are not uses. */
const users = (files: Array<[string, string]>, use: RegExp): string[] =>
  files
    .filter(([path]) => path !== `${SRC}/cf/erasure/job.ts`) // declares runErasure
    .filter(([, text]) =>
      text
        .split('\n')
        .some(l => use.test(l) && !/^\s*(\*|\/\/|\/\*)/.test(l) && !/\bfunction\s+\w+\(/.test(l))
    )
    .map(([path]) => path)
    .sort();

/** The erasure surfaces the account closing wiring builds. */
const closingSurfaces = (wiring: string): string[] =>
  [
    ...(/loginSurfaces: \(\) => \[([\s\S]*?)\n\s*\],/.exec(wiring)?.[1] ?? '').matchAll(
      /\w+Surface\b/g
    ),
  ].map(m => m[0]);

describe('who can delete or erase a shop', () => {
  const all = sources();

  it.each(PINNED)('$what is used only where the 14 days were checked', ({ use, files }) => {
    expect(users(all, use)).toEqual(files);
  });

  it('closing an account erases the login only', () => {
    const wiring = readFileSync(join(ROOT, SRC, 'services/account-closure.wiring.ts'), 'utf8');
    expect(closingSurfaces(wiring)).toEqual(['identitySurface']);
  });

  it('can fail: an extra caller and an extra surface are both seen', () => {
    const extra: [string, string] = [
      `${SRC}/services/new-caller.ts`,
      'await StoreService.delete(id, userId);',
    ];
    expect(users([...all, extra], PINNED[0]!.use)).toContain(extra[0]);
    expect(
      closingSurfaces('loginSurfaces: () => [\n identitySurface(a),\n mediaSurface(b),\n ],')
    ).toEqual(['identitySurface', 'mediaSurface']);
  });
});
