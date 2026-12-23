/**
 * This repo is public. Guard: no personal mailbox and no personal home path in a tracked text file.
 *
 * What it covers: a free-mail address (gmail, googlemail, icloud, yahoo, hotmail, outlook, proton ...), plain or url-encoded (`%40`), whose
 * local part is not one of the made-up fixture names below; and a macOS home path `/Users/<name>` or the Claude project slug `-Users-<name>`
 * whose <name> is not a placeholder. It does NOT see company-domain addresses (privacy@ebda.app etc. are public contact addresses and are
 * meant to be there), binary files, an address assembled from pieces, or git history. The file holds no personal address: made-up names
 * only, matched by pattern. Same design as ebda-foundation's test/no-personal-mailbox.test.ts and no-personal-home-path.test.ts.
 *
 * graphify-out/ is scanned for addresses too (PRIVACY-3528: its labels are now clean, so the exemption is gone) and stays skipped for home
 * paths only: it is generated (tracked on purpose, read by scripts/blast-radius.sh). apps/web/eslint.config.mjs is skipped for home paths
 * (one comment; the protect-config hook refused the edit here, fix it in a PR that changes only that file).
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ONE_DOMAIN = [
  'gmail.com',
  'googlemail.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'ymail.com',
  'rocketmail.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'protonmail.ch',
  'pm.me',
  'mail.com',
  'mail.ru',
  'fastmail.com',
  'fastmail.fm',
  'tutanota.com',
  'tutanota.de',
  'tuta.io',
  'tuta.com',
  'hey.com',
  'hushmail.com',
  'inbox.com',
  'web.de',
  'qq.com',
  '163.com',
  '126.com',
  'zoho.com',
  'zohomail.com',
];
const MANY_COUNTRIES = ['yahoo', 'hotmail', 'outlook', 'live', 'msn', 'gmx', 'yandex'];
const regexText = (s: string) => s.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
const FREE_MAIL = new RegExp(
  `[a-z0-9._+-]+(?:@|%(?:25)*40)(?:${ONE_DOMAIN.map(regexText).join('|')}|(?:${MANY_COUNTRIES.join('|')})\\.[a-z]{2,3}(?:\\.[a-z]{2})?)(?![a-z0-9-])`,
  'gi'
);

// Made-up local parts the tests use for Gmail dot / plus / case rules. Allowed at gmail.com and googlemail.com only; a first name alone is not on it.
const MADE_UP_LOCALS = new Set([
  'jane',
  'jane.doe',
  'jane+tag',
  'jane.doe+legal',
  'owner',
  'owner+1',
  'owner2',
  'o.w.n.e.r',
  'o.wner+promo',
  'buyer',
  'someone.else',
  'ab',
  'ab+1',
  'ab+2',
  'a.b',
  'b',
  '+x',
  'fresh.owner+x',
  'freshowner',
  'user',
  'brien',
]);
const MADE_UP_DOMAINS = new Set(['gmail.com', 'googlemail.com', 'mail.com']);
const at = (local: string, domain: string, sign = '@') => `${local}${sign}${domain}`;

export function personalMailboxes(text: string): string[] {
  return (text.match(FREE_MAIL) ?? []).filter(a => {
    const [local, domain] = a
      .toLowerCase()
      .replaceAll(/%(?:25)*40/g, '@')
      .split('@');
    return !(MADE_UP_DOMAINS.has(domain!) && MADE_UP_LOCALS.has(local!));
  });
}

const PLACEHOLDER = new Set([
  'you',
  'a',
  'x',
  'jane',
  'jane.doe',
  'user',
  'username',
  'name',
  'me',
  'someone',
  'example',
  'test',
  'runner',
  'shared',
  'runneradmin',
]);
const HOME_PATH = /(?:\/Users\/|-Users-)([A-Za-z0-9][A-Za-z0-9._]*)/g;
export function personalHomePaths(text: string): string[] {
  return [...text.matchAll(HOME_PATH)]
    .map(m => m[1]!)
    .filter(n => !PLACEHOLDER.has(n.toLowerCase()));
}

const ROOT = resolve(__dirname, '../..');
const GENERATED = (f: string) => f.startsWith('graphify-out/');
// this file's own examples of a home path are the other exception
const NO_PATH_SCAN = (f: string) =>
  GENERATED(f) ||
  f === 'apps/web/eslint.config.mjs' ||
  f === 'tests/unit/no-personal-address-in-repo.test.ts';

describe('no personal address or home path in a tracked text file', () => {
  it.each([
    ...ONE_DOMAIN,
    'yahoo.com',
    'yahoo.co.uk',
    'hotmail.fr',
    'outlook.com',
    'live.com',
    'gmx.de',
  ])('flags an address at %s', domain => {
    expect(personalMailboxes(`owner ${at('some.person', domain)}, here.`)).toEqual([
      at('some.person', domain),
    ]);
  });
  it('a first name alone, or a fixture at another provider, is flagged; a fixture at its own provider is not', () => {
    expect(personalMailboxes(at('ahmad', 'gmail.com'))).toHaveLength(1);
    expect(personalMailboxes(at('jane.doe', 'yahoo.com'))).toHaveLength(1);
    expect(personalMailboxes(at('JANE.DOE', 'Gmail.COM'))).toEqual([]);
    expect(personalMailboxes(at('O.Wner+promo', 'GoogleMail.com'))).toEqual([]);
  });
  it('finds the url-encoded form', () => {
    expect(personalMailboxes(`/u?email=${at('some.person', 'gmail.com', '%40')}&x=1`)).toHaveLength(
      1
    );
    expect(personalMailboxes(`/u?next=${at('some.person', 'gmail.com', '%2540')}`)).toHaveLength(1);
  });
  it('passes example domains, company addresses and hosts that only start like a provider', () => {
    expect(
      personalMailboxes(
        'someone@example.com, a@b.test, c@d.invalid, support@ebdaaistudio.com, privacy@ebda.app'
      )
    ).toEqual([]);
    expect(
      personalMailboxes(
        ['me.ebda.app', 'live.ebda.app', 'gmail.community'].map(h => at('a', h)).join(' ')
      )
    ).toEqual([]);
  });
  it('flags a real-looking home path in both forms and passes the placeholders', () => {
    expect(personalHomePaths('cd /Users/some.person/Desktop')).toEqual(['some.person']);
    expect(personalHomePaths('~/.claude/projects/-Users-somebody/memory')).toEqual(['somebody']);
    expect(
      personalHomePaths('/Users/you/x /Users/a/.claude -Users-jane/x ~/ <home-slug> $HOME')
    ).toEqual([]);
  });

  const files = execFileSync('git', ['ls-files', '-z'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  })
    .split('\0')
    .filter(Boolean);
  const scan = (pick: (text: string) => string[], skip: (f: string) => boolean) => {
    const hits: string[] = [];
    for (const f of files) {
      if (skip(f) || /\.(png|jpe?g|gif|webp|avif|woff2?|ttf|ico|pdf|zip|mp4|mp3|glb|gz)$/i.test(f))
        continue;
      let text: string;
      try {
        text = readFileSync(resolve(ROOT, f), 'utf8');
      } catch {
        continue;
      }
      if (pick(text).length) hits.push(f);
    }
    return hits;
  };
  it('no tracked file holds a personal free-mail address (names only)', () => {
    expect(scan(personalMailboxes, () => false)).toEqual([]);
  });
  it('no tracked file holds a personal home path (names only)', () => {
    expect(scan(personalHomePaths, NO_PATH_SCAN)).toEqual([]);
  });
});
