#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { CONFIG as DEPLOY_CHANGE_PATHS, protectedChanges } from './deploy-change-label.mjs';

// One bounded, read-only snapshot. Never query reviews from another head by fallback.
const query = `query($owner: String!, $name: String!, $pr: Int!, $head: GitObjectID!, $withCodex: Boolean!) {
  repository(owner: $owner, name: $name) {
    id nameWithOwner defaultBranchRef { name }
    object(oid: $head) {
      ... on Commit {
        oid
        author { user { id databaseId } }
        committer { email user { id databaseId } }
        signature { isValid state wasSignedByGitHub signer { id databaseId login } }
      }
    }
    pullRequest(number: $pr) {
      number state isDraft baseRefName headRefOid reviewDecision
      author { __typename ... on User { id databaseId } ... on Bot { id databaseId } }
      headRepository { id }
      files(first: 100) { totalCount pageInfo { hasNextPage } nodes { path changeType } }
      comments(last: 100) @include(if: $withCodex) {
        totalCount pageInfo { hasPreviousPage hasNextPage }
        nodes { author { __typename ... on Bot { databaseId } } body }
      }
      reviews(last: 100) {
        totalCount pageInfo { hasPreviousPage hasNextPage }
        nodes {
          author { __typename ... on User { id databaseId } }
          state submittedAt
          commit { oid }
        }
      }
    }
  }
}`;

const NO_APPROVAL = 'no-independent-exact-head-native-approval';
const BUILDER_NEEDS_HUMAN = 'builder-pr-needs-native-human-approval';
const BUILDER_MONEY_NEEDS_HUMAN = 'builder-pr-money-needs-native-human-approval';

// AI-SCOPE-BOT-1221 (Ahmad): "AI for all non-money". The AI receipt counts for a builder PR unless a changed path is in the repo's ONE
// money / auth / deploy list (scripts/ci/deploy-change-paths.json, the `deploy-change` label gate; never a second copy; a guard test in
// test-review-provenance.mjs fails when a money-looking module under packages/repo/src/do or apps/api/src/services is missing from it).
// GraphQL gives paths and a change type, not the diff, so this is a SUPERSET of that gate: a path is protected when it would be as an edit
// OR a delete, any migration file counts (a DROP cannot be read here), any wrangler config counts, and so does an infra-delete file.
// GraphQL gives only the NEW path of a renamed or copied file, so a rename, copy, type change (or an unknown change type) is always
// protected: it could move money code under a harmless name. An unreadable, truncated or over-100-file list is protected too.
const anyMatch = (list, file) => (Array.isArray(list) ? list : [list]).some(x => new RegExp(x).test(file));
const PLAIN_STATUS = { ADDED: 'A', MODIFIED: 'M', DELETED: 'D' };
export function touchesProtectedPath(files) {
  if (!Array.isArray(files?.nodes) || files.totalCount !== files.nodes.length || files.nodes.length < 1 ||
      files.nodes.length > 100 || files.pageInfo?.hasNextPage !== false) return true;
  return files.nodes.some(f => {
    if (typeof f?.path !== 'string' || !f.path || !Object.hasOwn(PLAIN_STATUS, f.changeType)) return true;
    return protectedChanges([{ file: f.path, status: 'M' }, { file: f.path, status: 'D' }]).length > 0 ||
      anyMatch(DEPLOY_CHANGE_PATHS.destructiveMigration.paths, f.path) ||
      anyMatch(DEPLOY_CHANGE_PATHS.infraDelete.deletedFiles, f.path);
  });
}

const fullSha =/^[0-9a-f]{40}$/;
const repoName = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i;
const nodeId = value => typeof value === 'string' && /^[A-Za-z0-9_+/=-]{1,200}$/.test(value);
const positiveId = value => Number.isSafeInteger(value) && value > 0;
// GitHub's fixed web-flow account: the identity that signs commits made through the GitHub API
// (including GitHub App commits). Same on every GitHub instance; never configurable.
const WEB_FLOW_DATABASE_ID = 19864447;
const WEB_FLOW_LOGIN = 'web-flow';
const WEB_FLOW_COMMITTER_EMAIL = 'noreply@github.com';
const deny = reason => ({ ok: false, reason });
const reviewerId = actor => actor?.__typename === 'User' && nodeId(actor.id) ? actor.id : null;

// Optional narrow exception: PRs authored by these GitHub App bots may carry GitHub-signed heads.
// Only valid with a human reviewer allowlist, and never overlapping the Codex reviewer bot.
function validBuilderBots(ids, codexBotId, reviewerCount) {
  if (ids === undefined) return true;
  return Array.isArray(ids) && ids.length >= 1 && ids.length <= 4 && ids.every(positiveId) &&
    new Set(ids).size === ids.length && !ids.includes(codexBotId) && reviewerCount > 0;
}

function validPolicy(policy, repo) {
  const reviewers = policy?.nativeReviewerIds;
  return policy?.repository === repo && nodeId(policy.repositoryId) &&
    Array.isArray(reviewers) && reviewers.every(nodeId) && new Set(reviewers).size === reviewers.length &&
    (policy.codexReviewerBotId === undefined || positiveId(policy.codexReviewerBotId)) &&
    (reviewers.length > 0 || policy.codexReviewerBotId !== undefined) &&
    validBuilderBots(policy.builderBotIds, policy.codexReviewerBotId, reviewers.length);
}

function complete(history) {
  return Array.isArray(history?.nodes) && history.totalCount === history.nodes.length &&
    history.nodes.length <= 100 && history.pageInfo?.hasPreviousPage === false && history.pageInfo.hasNextPage === false;
}

function codexReceipt(pull, people, head, botId) {
  if (!people.every(person => positiveId(person?.databaseId) && person.databaseId !== botId))
    return deny('unattributable-or-nonindependent-codex-actor');
  if (!complete(pull.comments) || pull.comments.nodes.some(comment => !comment?.author || typeof comment.body !== 'string'))
    return deny('incomplete-github-comment-history');

  // GraphQL Bot.databaseId is the numeric GitHub actor identity used by REST user.id.
  // A matching string from any other GitHub actor is not the receipt.
  const summaries = pull.comments.nodes.filter(comment =>
    comment.author.__typename === 'Bot' && comment.author.databaseId === botId &&
    comment.body.split(/\r?\n/, 1)[0] === '<!-- codex-pull-request-review-summary -->');
  if (summaries.length !== 1) return deny('no-unique-configured-codex-receipt');
  const match = /^<!-- codex-review-state:v1 (\{.+\}) -->$/.exec(summaries[0].body.split(/\r?\n/, 2)[1] ?? '');
  if (!match) return deny('invalid-codex-receipt');
  let review;
  try {
    review = JSON.parse(match[1])?.code_review;
  } catch {
    return deny('invalid-codex-receipt');
  }
  if (review?.commit_sha !== head || review.status !== 'completed' ||
      review.has_any_findings !== false || review.has_unresolved_findings !== false)
    return deny('codex-receipt-not-clean-and-current');
  return { ok: true, reason: 'exact-codex-receipt-observed' };
}

export function evaluate(snapshot, { repo, pr, head, policy }) {
  if (!repoName.test(repo) || !Number.isSafeInteger(pr) || pr < 1 || !fullSha.test(head) || !validPolicy(policy, repo))
    return deny('invalid-input-or-policy');
  if (!snapshot || typeof snapshot !== 'object' || 'errors' in snapshot) return deny('github-snapshot-unavailable');
  const repository = snapshot.data?.repository;
  const pull = repository?.pullRequest;
  const commit = repository?.object;
  const defaultBranch = repository?.defaultBranchRef?.name;
  if (!pull || repository.id !== policy.repositoryId || repository.nameWithOwner !== repo ||
      pull.headRepository?.id !== repository.id || pull.number !== pr || pull.headRefOid !== head ||
      typeof defaultBranch !== 'string' || !defaultBranch || pull.baseRefName !== defaultBranch ||
      pull.state !== 'OPEN' || pull.isDraft !== false || commit?.oid !== head)
    return deny('not-current-same-repo-ready-default-branch-head');

  const signature = commit.signature;
  const signer = signature?.signer?.id;
  const author = commit.author?.user?.id;
  const builder = pull.author?.__typename === 'Bot';
  let excluded;
  let people;
  if (builder) {
    // Builder path: the PR and head commit are authored by a policy-listed GitHub App bot and the
    // head is a GitHub-signed (web-flow) commit with no human committer. Every condition is required.
    // ASSUMPTION (open question, unverified live): the head author is bound to the PR author by
    // commit.author.user.id === pull.author.id. GitHub derives commit.author.user from the author
    // EMAIL, and we have not shown that no one can craft an email that resolves to the bot's user id.
    // The pinned-human exact-head approval required below is the backstop for that gap.
    const bot = pull.author;
    const committed = commit.committer;
    if (!Array.isArray(policy.builderBotIds) || !positiveId(bot.databaseId) ||
        !policy.builderBotIds.includes(bot.databaseId) || !nodeId(bot.id) || author !== bot.id ||
        !committed || committed.user !== null || committed.email !== WEB_FLOW_COMMITTER_EMAIL ||
        signature?.isValid !== true || signature.state !== 'VALID' || signature.wasSignedByGitHub !== true ||
        signature.signer?.databaseId !== WEB_FLOW_DATABASE_ID || signature.signer.login !== WEB_FLOW_LOGIN ||
        !nodeId(signer))
      return deny('unattributable-head-signature');
    excluded = new Set([bot.id, author, signer]);
    people = [commit.author.user, signature.signer, bot];
  } else {
    const committer = commit.committer?.user?.id;
    const pullAuthor = reviewerId(pull.author);
    // GitHub's web-flow signature proves GitHub signed the object, not that this user signed it.
    if (!nodeId(author) || !nodeId(committer) || !pullAuthor || signer !== author ||
        signature.isValid !== true || signature.state !== 'VALID' || signature.wasSignedByGitHub !== false)
      return deny('unattributable-head-signature');
    excluded = new Set([author, committer, pullAuthor, signer]);
    people = [commit.author?.user, commit.committer?.user, signature.signer, pull.author];
  }

  const reviews = pull.reviews;
  if (!complete(reviews))
    return deny('incomplete-github-review-history');
  if (pull.reviewDecision === 'CHANGES_REQUESTED') return deny('changes-requested');
  if (![null, 'APPROVED', 'REVIEW_REQUIRED'].includes(pull.reviewDecision))
    return deny('invalid-github-review-decision');

  const latest = new Map();
  for (const review of reviews.nodes) {
    // A null row may conceal a decision, unlike a present review whose actor is not allowlisted.
    if (!review || typeof review !== 'object' || !review.author) return deny('invalid-github-review-row');
    const id = reviewerId(review.author);
    if (!id || !policy.nativeReviewerIds.includes(id) || excluded.has(id)) continue;
    if (['COMMENTED', 'PENDING'].includes(review.state)) continue;
    if (!['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state) ||
        typeof review.submittedAt !== 'string' || !Number.isFinite(Date.parse(review.submittedAt)) ||
        !fullSha.test(review.commit?.oid))
      return deny('invalid-allowlisted-review');

    const at = Date.parse(review.submittedAt);
    const earlier = latest.get(id);
    if (earlier?.at === at) return deny('ambiguous-allowlisted-review-order');
    if (!earlier || at > earlier.at) latest.set(id, { at, state: review.state, head: review.commit.oid });
  }

  if ([...latest.values()].some(review => review.state !== 'APPROVED'))
    return deny('allowlisted-review-dismissed-or-changes-requested');
  if ([...latest.values()].some(review => review.head === head))
    return { ok: true, reason: 'exact-native-evidence-observed' };
  // AI-APPROVE-1221: for a builder-bot head the independent AI receipt (the exact Codex receipt rules, unchanged) counts like a
  // pinned human's native approval, EXCEPT when the PR touches money, auth or a destructive change: then only the human counts.
  if (builder) {
    if (policy.codexReviewerBotId === undefined) return deny(BUILDER_NEEDS_HUMAN);
    if (touchesProtectedPath(pull.files)) return deny(BUILDER_MONEY_NEEDS_HUMAN);
  }
  if (policy.codexReviewerBotId !== undefined)
    return codexReceipt(pull, people, head, policy.codexReviewerBotId);
  return deny('no-independent-exact-head-native-approval');
}

export async function probe(input, token, request = fetch) {
  if (!repoName.test(input.repo) || !Number.isSafeInteger(input.pr) || input.pr < 1 || input.pr > 2_147_483_647 ||
      !fullSha.test(input.head) || !validPolicy(input.policy, input.repo))
    return deny('invalid-input-or-policy');
  if (typeof token !== 'string' || !token.trim()) return deny('github-read-token-missing');
  const [owner, name] = input.repo.split('/');
  async function read(withCodex) {
    const response = await request('https://api.github.com/graphql', {
      method: 'POST', // The sole operation is the static query above, never a mutation.
      redirect: 'error',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', 'user-agent': 'ebda-review-provenance-audit' },
      body: JSON.stringify({ query, variables: { owner, name, pr: input.pr, head: input.head, withCodex } }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return deny('github-snapshot-unavailable');
    const snapshot = await response.json();
    const effectivePolicy = withCodex ? input.policy : { ...input.policy, codexReviewerBotId: undefined };
    return evaluate(snapshot, { ...input, policy: effectivePolicy });
  }
  try {
    if (input.policy.codexReviewerBotId !== undefined && input.policy.nativeReviewerIds.length === 0)
      return await read(true);
    const native = await read(false);
    return input.policy.codexReviewerBotId !== undefined &&
      [NO_APPROVAL, BUILDER_NEEDS_HUMAN].includes(native.reason)
      ? await read(true) : native;
  } catch {
    return deny('github-snapshot-unavailable');
  }
}

function parseArgs(args) {
  const allowed = new Set(['--repo', '--pr', '--head', '--policy']);
  const options = new Map();
  if (args.length !== 8) throw new Error('invalid-input');
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    if (!allowed.has(key) || options.has(key) || !args[i + 1]) throw new Error('invalid-input');
    options.set(key, args[i + 1]);
  }
  if (!/^[1-9][0-9]*$/.test(options.get('--pr'))) throw new Error('invalid-input');
  return { repo: options.get('--repo'), pr: Number(options.get('--pr')), head: options.get('--head'),
    policy: JSON.parse(readFileSync(options.get('--policy'), 'utf8')) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let result;
  try {
    const input = parseArgs(process.argv.slice(2));
    result = await probe(input, process.env.GITHUB_TOKEN);
  } catch {
    result = deny('invalid-arguments-or-unreadable-policy');
  }
  // Do not emit token, API body, actor data, filesystem paths or review text.
  process.stdout.write(JSON.stringify(result) + '\n');
  process.exitCode = result.ok ? 0 : 1;
}
