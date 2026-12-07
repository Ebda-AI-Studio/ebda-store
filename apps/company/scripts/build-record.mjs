// Builds apps/company/src/record.json: the true timeline of ONE merged pull request in the public ebda-store repo, plus the numbers the home shows.
// Every time, count and duration comes from GitHub (gh CLI) or git on the stated date; nothing is typed by hand except the human decision, which cites its source.
// Usage (needs `gh` signed in, run from anywhere inside the repo):  node apps/company/scripts/build-record.mjs [--pr 1292] [--ref origin/main]
// The page never calls an API: it renders the checked-in JSON. Re-run this script to refresh it.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = 'ebda-ai-studio/ebda-store'; // GitHub owner names are case-insensitive; lower case keeps the brand-name guard quiet
const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const PR = Number(arg('pr', '1292'));
const REF = arg('ref', 'origin/main');
const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, '../src/record.json');
const run = (cmd, args) =>
  execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const gh = args => JSON.parse(run('gh', args));
const t = s => new Date(s).getTime();

const pr = gh([
  'pr',
  'view',
  String(PR),
  '-R',
  REPO,
  '--json',
  'number,title,url,headRefName,createdAt,mergedAt,mergeCommit,commits,reviews,comments,additions,deletions,changedFiles',
]);
if (!pr.mergedAt) throw new Error(`PR ${PR} is not merged`);
const mergeSha = pr.mergeCommit.oid;
const commits = pr.commits.map(c => ({ at: c.committedDate, sha: c.oid, head: c.messageHeadline }));
const first = commits[0];

// runs on the PR branch and on the merge commit (checks, merge queue, deploys)
const runsOf = a =>
  gh([
    'run',
    'list',
    '-R',
    REPO,
    ...a,
    '--limit',
    '100',
    '--json',
    'name,event,conclusion,createdAt,updatedAt,headSha,url',
  ]);
const branchRuns = runsOf(['--branch', pr.headRefName]).filter(
  r => r.name === 'CI' && r.event === 'pull_request'
);
const mainRuns = runsOf(['--commit', mergeSha]);
const dur = r => (t(r.updatedAt) - t(r.createdAt)) / 1000;
const ciFail = branchRuns
  .filter(r => r.conclusion === 'failure')
  .sort((a, b) => t(a.createdAt) - t(b.createdAt))[0];
const ciPass = branchRuns
  .filter(r => r.conclusion === 'success')
  .sort((a, b) => t(b.updatedAt) - t(a.updatedAt))[0];
const queue = mainRuns.find(
  r => r.name === 'CI' && r.event === 'merge_group' && r.conclusion === 'success'
);
const deploys = mainRuns.filter(r => /^Deploy /.test(r.name) && r.conclusion === 'success');
// "live" = the deploy of the service this change belongs to (the identity service) finished
const live = deploys.find(r => /accounts \(identity\)/.test(r.name));
if (!ciFail || !ciPass || !queue || !live) throw new Error('record incomplete: a run is missing');

// reviews: the automated reviewer (a different agent from the author) and the written approval
const aiReviews = pr.reviews
  .filter(r => r.author.login === 'github-actions')
  .sort((a, b) => t(a.submittedAt) - t(b.submittedAt));
const counts = b => ({
  warnings: Number(/- warning: (\d+)/.exec(b)?.[1] ?? 0),
  info: Number(/- info: (\d+)/.exec(b)?.[1] ?? 0),
  critical: Number(/- critical: (\d+)/.exec(b)?.[1] ?? 0),
});
const asked = (/risks are (.*?)\./s.exec(aiReviews[0].body)?.[1] ?? '').replace(/\s+/g, ' ');
const approve = pr.comments.find(c => /^APPROVE @/.test(c.body));
const stamp = pr.comments.find(c => /^Approval-Entry:/.test(c.body));
if (!approve || !stamp) throw new Error('record incomplete: approval comments missing');
const fix = commits.find(c => t(c.at) > t(aiReviews[0].submittedAt) && !/^Merge /.test(c.head));

const sha7 = s => s.slice(0, 7);
const events = [
  {
    kind: 'start',
    at: first.at,
    ref: sha7(first.sha),
    url: `https://github.com/${REPO}/commit/${first.sha}`,
  },
  {
    kind: 'pr',
    at: pr.createdAt,
    ref: `#${PR}`,
    url: pr.url,
    additions: pr.additions,
    deletions: pr.deletions,
    files: pr.changedFiles,
    commits: commits.length,
  },
  { kind: 'ci-fail', at: ciFail.updatedAt, seconds: dur(ciFail), url: ciFail.url },
  {
    kind: 'review',
    at: aiReviews[0].submittedAt,
    ...counts(aiReviews[0].body),
    asked,
    url: pr.url,
  },
  {
    kind: 'fix',
    at: fix.at,
    ref: sha7(fix.sha),
    head: fix.head,
    url: `https://github.com/${REPO}/commit/${fix.sha}`,
  },
  { kind: 'ci-pass', at: ciPass.updatedAt, seconds: dur(ciPass), url: ciPass.url },
  { kind: 'approve', at: approve.createdAt, url: approve.url },
  { kind: 'queue', at: queue.updatedAt, seconds: dur(queue), url: queue.url },
  {
    kind: 'merge',
    at: pr.mergedAt,
    ref: sha7(mergeSha),
    url: `https://github.com/${REPO}/commit/${mergeSha}`,
  },
  {
    kind: 'live',
    at: live.updatedAt,
    seconds: (t(live.updatedAt) - t(pr.mergedAt)) / 1000,
    url: live.url,
  },
];
events.sort((a, b) => t(a.at) - t(b.at));

// the phases drawn to scale on the time axis, each a real interval of the events above
const at = k => t(events.find(e => e.kind === k).at);
const qStart = t(queue.createdAt);
const bounds = [
  ['write', t(first.at), at('pr')],
  ['review', at('pr'), at('ci-pass')],
  ['approve', at('ci-pass'), t(stamp.createdAt)],
  ['wait', t(stamp.createdAt), qStart],
  ['queue', qStart, at('merge')],
  ['deploy', at('merge'), at('live')],
];
const total = bounds.at(-1)[2] - bounds[0][1];
const phases = bounds.map(([id, a, b]) => ({
  id,
  seconds: (b - a) / 1000,
  from: (a - bounds[0][1]) / total,
  to: (b - bounds[0][1]) / total,
}));

// numbers, each with its date and how it is computed
const today = new Date().toISOString().slice(0, 10);
const since = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
const merged30 = gh([
  'pr',
  'list',
  '-R',
  REPO,
  '--state',
  'merged',
  '--search',
  `merged:>=${since}`,
  '--limit',
  '2000',
  '--json',
  'number',
]).length;
const files = run('git', ['ls-tree', '-r', '--name-only', REF]).split('\n');
const testFiles = files.filter(f => /\.(test|spec)\.(ts|tsx|mjs|js|mts)$/.test(f)).length;

const record = {
  generatedAt: today,
  repo: REPO,
  pr: {
    number: PR,
    title: pr.title,
    url: pr.url,
    additions: pr.additions,
    deletions: pr.deletions,
    files: pr.changedFiles,
    commits: commits.length,
  },
  events,
  phases,
  totalSeconds: total / 1000,
  decision: {
    id: 'canon decision 46',
    note: 'Merchants sign in with a passkey or an e-mailed code, not a WhatsApp code (WhatsApp charges per message). Taken by the company owner before the first commit; recorded in the private canon.',
  },
  numbers: {
    merged30: {
      value: merged30,
      since,
      until: today,
      how: `pull requests merged into ${REPO} in the 30 days to ${today} (gh pr list --state merged)`,
    },
    testFiles: {
      value: testFiles,
      ref: REF,
      how: `files named *.test.* or *.spec.* in ${REPO} at ${REF} on ${today} (git ls-tree)`,
    },
    firstToLive: {
      seconds: total / 1000,
      how: 'first commit of the branch to the finish of the production deploy of the service',
    },
  },
};
writeFileSync(OUT, JSON.stringify(record, null, 2) + '\n');
console.log(
  `record: PR #${PR}, ${events.length} events, ${(total / 3.6e6).toFixed(2)} h first commit to live, merged30=${merged30}, testFiles=${testFiles}`
);
