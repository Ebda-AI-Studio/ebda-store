#!/usr/bin/env node
// Mechanical slop guards with a baseline that can only shrink (os/standard/pr-quality.md).
//   rules: no-any | no-console | todo-no-issue | emoji-copy | duplicate-helper | unused-export
// Every violation gets a stable id (rule|file|content-hash, NOT a line number). The baseline is the set of ids that existed when
// the guard was adopted. A PR fails when it adds an id the baseline lacks. Ruling RATCHET-ADDONLY-1: a STALE baseline id (a violation that
// no longer exists) is only a notice on a PR; it fails with --strict-stale (or RATCHET_STRICT_STALE=1), which the nightly baseline-shrink job
// runs before it rewrites the baseline with --update. In --base-root mode the PR's own copy of the baseline is no longer judged: the PR's
// ACTUAL violations are judged against the BASE branch's baseline, so a PR can neither be failed by, nor hide behind, its own baseline edits.
//   node slop-guard.mjs [--root DIR] [--config FILE] [--baseline FILE] [--update] [--list]
//   --update  rewrite the baseline to the current set; REFUSES when that would add an id
//   --base-root DIR  (CI) DIR is a checkout of the BASE branch. The guard code runs from DIR, the PR is only scanned (--root). The ratchet is
//     then enforced against DIR's baseline, not the PR's copy: the PR baseline may not contain an id DIR's lacks, no violation outside DIR's
//     baseline is allowed, and none of the PR's eslint-suppressions.json may total more per rule than DIR's. DIR's .pr-quality.json also wins.
//     A DIR with no baseline yet (the adoption PR) falls back to the plain check.
//   --merge-base-root DIR  (CI; built by merge-base-tree.sh) a data tree of the ratchet files as of merge-base(base, PR head) plus `.mb-touched`, the
//     files the PR changed since then. Rule for EVERY ratchet entry (slop id, eslint suppression entry, capability baseline id): the allowed value is the
//     base TIP's. The ONE exception: an entry the PR leaves unchanged (same key, its source file NOT in `.mb-touched`) may keep its merge-base value, so
//     a main that shrank after the PR branched does not fail it. Anything the PR touches is judged against the tip, so an OLD merge-base cannot
//     resurrect an exemption on code the PR edits. merge-base-tree.sh refuses (no `.mb-touched` written => plain tip comparison) when the merge-base is
//     more than 200 commits or 7 days behind the tip (MB_MAX_COMMITS / MB_MAX_DAYS).
// Config (.pr-quality.json): { "roots": ["apps","packages"], "locales": ["apps/web/messages"], "baseline": ".pr-quality-baseline.json",
//   "skip": ["generated"], "frameworkExports": ["extra names"], "ruleExemptions": [{ "rule": "unused-export", "path": "<foundation.lock.json dir>",
//   "reason": "...", "requires": "<foundation.lock.json parity test>" }] }.  Ruling SLOP-VENDORED-1: the ONLY exemption that exists. It waives the
//   `unused-export` rule (never another rule) for exactly the vendored foundation folder, and only while the lock proves every vendored file
//   byte-matches the tagged release and its parity test exists. Any wider path, another rule or a failed proof = the exemption is OFF and the
//   violations count again.   Inline escape on the same or previous line:  pq-allow(rule): reason
//   duplicate-helper has its own narrow escape (Ruling SLOP-TWIN-1): `// pq-allow(duplicate-helper): twin of <path>` above BOTH copies, each pointing at the
//   other; honoured only while the twin file exists, has the same function with an identical body, and points back.
import { readFileSync, readdirSync, lstatSync, existsSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join, relative, resolve, sep, isAbsolute, posix } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';

export const RULES = ['no-any', 'no-console', 'todo-no-issue', 'emoji-copy', 'duplicate-helper', 'unused-export'];
const CODE = /\.(?:[cm]?[jt]sx?)$/;
const SKIP_DIRS = new Set(['node_modules', '.next', 'dist', '.open-next', '.wrangler', '.turbo', 'coverage', 'build', 'out', '.git', 'graphify-out']);
const FRAMEWORK = new Set(['metadata', 'generateMetadata', 'generateStaticParams', 'dynamic', 'dynamicParams', 'revalidate', 'runtime', 'config', 'viewport', 'generateViewport', 'fetchCache', 'preferredRegion', 'maxDuration', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'middleware', 'register']);
const isTest = (p) => /(?:^|\/)(?:__tests__|tests?|e2e|__mocks__|fixtures|scripts|loadtests|spikes)\/|\.(?:test|spec|stories)\.[cm]?[jt]sx?$|\.d\.ts$|\.config\.[cm]?[jt]s$/.test(p);
const h = (s) => createHash('sha1').update(s).digest('hex').slice(0, 10);

/** JSON from a regular file inside the checkout; a symlink (possibly out of it) is refused, and a parse error never echoes file content */
export function readJsonRegular(path) {
  if (lstatSync(path).isSymbolicLink()) throw new Error(`${path} is a symlink: refused`);
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { throw new Error(`${path} is not valid JSON`); }
}

export function walk(root, dirs, skip = []) {
  const out = [];
  const bad = new Set([...SKIP_DIRS, ...skip]);
  const rec = (d) => {
    for (const name of readdirSync(d)) {
      if (bad.has(name)) continue;
      const p = join(d, name);
      // lstat, never stat: a symlink in a PR checkout could point out of it (/etc, ~/.ssh) and the scanner would read it
      const st = lstatSync(p);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) rec(p);
      else if (st.isFile()) out.push(relative(root, p).split('\\').join('/'));
    }
  };
  for (const d of dirs) {
    const top = join(root, d);
    if (existsSync(top) && !lstatSync(top).isSymbolicLink()) rec(top);
  }
  return out.sort();
}

const allowed = (lines, i, rule) => new RegExp(`pq-allow\\(${rule}\\):\\s*\\S`).test((lines[i - 1] ?? '') + '\n' + lines[i]);

function lineRules(file, text, add) {
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    const code = line.replace(/\/\/.*$/, '');
    const isComment = /^\s*(?:\/\/|\/?\*)/.test(line);
    if (!isComment && /(?::\s*any\b(?!\w)|\bas any\b|<any[>,]|\bany\[\])/.test(code) && !allowed(lines, i, 'no-any')) add('no-any', file, line.trim(), i + 1);
    if (!isComment && /\bconsole\.log\(/.test(code) && !allowed(lines, i, 'no-console')) add('no-console', file, line.trim(), i + 1);
    if (/(?:\/\/|\/\*|^\s*\*)[^\n]*\b(?:TODO|FIXME|XXX|HACK)\b/.test(line) && !/#\d+|\/issues\/\d+/.test(line) && !allowed(lines, i, 'todo-no-issue')) add('todo-no-issue', file, line.trim(), i + 1);
  });
}

function bodyAt(text, from) {
  const open = text.indexOf('{', from);
  if (open < 0) return null;
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return text.slice(open, i + 1);
  }
  return null;
}
const normalise = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').replace(/\s+/g, ' ').trim();

// Ruling SLOP-TWIN-1: `// pq-allow(duplicate-helper): twin of <path>` on the line directly above a function (or on its line).
const TWIN = /pq-allow\(duplicate-helper\):\s*twin of\s+([^\s;,)]+)/;

/** every function declaration: name, normalised-body hash + length, line count, and its twin annotation (path) when it has one */
function allFunctions(text) {
  const out = [];
  const lines = text.split('\n');
  const re = /(?:^|\n)\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*[<(]/g;
  for (let m; (m = re.exec(text)); ) {
    const body = bodyAt(text, m.index + m[0].length);
    if (!body) continue;
    const n = normalise(body);
    const kw = m.index + m[0].indexOf('function');
    const line = text.slice(0, kw).split('\n').length - 1;
    const twin = TWIN.exec((lines[line - 1] ?? '') + '\n' + (lines[line] ?? ''))?.[1] ?? null;
    out.push({ name: m[1], hash: h(n), len: n.length, nlines: body.split('\n').length, twin });
  }
  return out;
}

function functions(text) {
  return allFunctions(text).filter((f) => f.len >= 160 && f.nlines >= 5 && !FRAMEWORK.has(f.name));
}

export function scan({ root, config = {}, baseRoot = null, upstream = fetchUpstream, exemption = null }) {
  const roots = config.roots ?? ['apps', 'packages', 'src'];
  const fw = new Set([...FRAMEWORK, ...(config.frameworkExports ?? [])]);
  const viol = new Map(); // id -> description
  const add = (rule, file, text, line) => viol.set(`${rule}|${file}|${h(text)}`, `${file}${line ? `:${line}` : ''} ${rule}  ${text.slice(0, 100)}`);
  const files = walk(root, roots, config.skip).filter((f) => CODE.test(f));
  const app = files.filter((f) => !isTest(f));
  const src = new Map(app.map((f) => [f, readFileSync(join(root, f), 'utf8')]));
  for (const [f, t] of src) lineRules(f, t, add);

  // SLOP-TWIN-1: a deliberate byte-equal twin is accepted ONLY as a pair: (a) the named twin file exists, (b) it has the same
  // function with an identical body, (c) it carries the matching annotation pointing back. Anything else still fails.
  const all = new Map([...src].map(([f, t]) => [f, allFunctions(t)]));
  const twinOk = (f, fn) => {
    if (!fn.twin) return false;
    const other = (all.get(fn.twin) ?? []).find((y) => y.name === fn.name);
    return !!other && other.hash === fn.hash && other.twin === f;
  };
  for (const [f, fns] of all)
    for (const fn of fns)
      if (fn.twin && !twinOk(f, fn))
        viol.set(`duplicate-helper|${f}|${fn.name}|twin-invalid`, `${f} duplicate-helper  ${fn.name} claims "twin of ${fn.twin}" but that file is missing, has no identical ${fn.name}, or does not point back`);

  const groups = new Map();
  for (const [f, t] of src) for (const fn of functions(t)) groups.set(fn.hash, [...(groups.get(fn.hash) ?? []), { f, name: fn.name, fn }]);
  for (const [hash, g] of groups) {
    if (new Set(g.map((x) => x.f)).size < 2) continue;
    for (const x of g) {
      if (twinOk(x.f, x.fn)) continue;
      viol.set(`duplicate-helper|${x.f}|${x.name}|${hash}`, `${x.f} duplicate-helper  ${x.name} has the same body in ${g.filter((y) => y.f !== x.f).map((y) => y.f).join(', ')}`);
    }
  }

  const idents = new Map();
  for (const [f, t] of src) idents.set(f, new Set(t.match(/[A-Za-z_$][\w$]*/g) ?? []));
  const decl = /^export\s+(?:declare\s+)?(?:async\s+)?(?:const|let|function\*?|class|abstract class|type|interface|enum)\s+([A-Za-z_$][\w$]*)/gm;
  for (const [f, t] of src) {
    for (let m; (m = decl.exec(t)); ) {
      const name = m[1];
      if (fw.has(name)) continue;
      const line = t.slice(0, m.index).split('\n').length - 1;
      if (allowed(t.split('\n'), line, 'unused-export')) continue;
      let used = false;
      for (const [g, set] of idents) if (g !== f && set.has(name)) { used = true; break; }
      if (!used) viol.set(`unused-export|${f}|${name}`, `${f}:${line + 1} unused-export  ${name} is exported but nothing else imports it`);
    }
  }

  const waived = exemption ?? vendoredExemption(root, config, baseRoot, upstream);
  if (waived.dir) {
    if (waived.note) console.log(`slop-guard: ${waived.note}`);
    for (const id of [...viol.keys()]) if (id.startsWith('unused-export|') && id.split('|')[1].startsWith(`${waived.dir}/`)) viol.delete(id);
  } else if ((config.ruleExemptions ?? []).length) {
    console.error(`slop-guard: the ruleExemptions entry is OFF (${waived.why}); the findings count`);
  }

  const EMOJI = /\p{Extended_Pictographic}/u;
  for (const d of config.locales ?? []) {
    for (const f of walk(root, [d], config.skip).filter((x) => x.endsWith('.json'))) {
      readFileSync(join(root, f), 'utf8').split('\n').forEach((line, i) => {
        const bare = line.replace(/[\u00A9\u00AE\u2122\uFE0F]/g, '');
        if (EMOJI.test(bare)) add('emoji-copy', f, line.trim(), i + 1);
      });
    }
  }
  return viol;
}

/** the merge-base reference tree, or null when it is absent (no `.mb-touched` = disabled = tip comparison) */
export function mergeBaseRef(dir) {
  if (!dir || !existsSync(join(dir, '.mb-touched'))) return null;
  const list = (f) => (existsSync(join(dir, f)) ? new Set(readFileSync(join(dir, f), 'utf8').split('\n').filter(Boolean)) : new Set());
  // `.mb-paths` = every path in the merge-base tree; a missing list means no id can name a real file (fail closed: tip comparison)
  return { dir, touched: list('.mb-touched'), paths: list('.mb-paths') };
}
/** the source file an id names (`rule|path|...`) ONLY when that path is a real file in the merge-base tree; otherwise null = no merge-base allowance
 *  (route ids like `/dashboard`, dotted names like `analytics.dashboard` and ids with no path are judged against the base tip alone) */
export const sourceOfId = (id, mb) => { const p = id.split('|')[1]; return p && mb.paths.has(p) ? p : null; };

/** per ENTRY (`suppressions-file`, source key, rule) counts over every eslint-suppressions.json under root */
export function eslintEntries(root, roots = ['apps', 'packages']) {
  const rootFile = join(root, 'eslint-suppressions.json');
  const names = [...(existsSync(rootFile) && lstatSync(rootFile).isFile() ? ['eslint-suppressions.json'] : []), ...walk(root, roots).filter((f) => f.endsWith('/eslint-suppressions.json'))];
  const entries = new Map();
  for (const f of names) {
    const data = readJsonRegular(join(root, f));
    for (const [src, rules] of Object.entries(data)) for (const [rule, v] of Object.entries(rules)) entries.set(JSON.stringify([f, src, rule]), { f, src, rule, n: v?.count ?? 0 });
  }
  return { entries, files: names.length };
}

/** sum of counts per `suppressions-file|rule` over every eslint-suppressions.json under root (a moved file keeps its total) */
export function eslintTotals(root, roots = ['apps', 'packages']) {
  const rootFile = join(root, 'eslint-suppressions.json');
  const names = [...(existsSync(rootFile) && lstatSync(rootFile).isFile() ? ['eslint-suppressions.json'] : []), ...walk(root, roots).filter((f) => f.endsWith('/eslint-suppressions.json'))];
  const totals = new Map();
  for (const f of names) {
    const data = readJsonRegular(join(root, f));
    for (const rules of Object.values(data)) for (const [rule, v] of Object.entries(rules)) totals.set(`${f}|${rule}`, (totals.get(`${f}|${rule}`) ?? 0) + (v?.count ?? 0));
  }
  return { totals, files: names.length };
}

/** entries whose count exceeds the allowed one: the base TIP's, or (untouched source file, merge-base reference `mb`) the larger of tip and merge-base.
 *  A base with no suppression files at all is the adoption PR: nothing to compare. Per ENTRY, never a per-file total: entries cannot be traded. */
export function eslintGrowth(root, baseRoot, roots, mb = null) {
  const base = eslintEntries(baseRoot, roots);
  if (base.files === 0) return [];
  const cur = eslintEntries(root, roots);
  const ref = mb ? eslintEntries(mb.dir, roots) : null;
  const out = [];
  for (const [k, e] of cur.entries) {
    const tip = base.entries.get(k)?.n ?? 0;
    let allowed = tip;
    if (ref && ref.files > 0) {
      const dir = e.f.includes('/') ? e.f.slice(0, e.f.lastIndexOf('/')) : '.';
      const paths = [e.src, dir === '.' ? e.src : `${dir}/${e.src}`];
      const real = paths.some((x) => mb.paths.has(x)); // the source must be a real file at the merge-base
      const touched = paths.some((x) => mb.touched.has(x));
      if (real && !touched) allowed = Math.max(tip, ref.entries.get(k)?.n ?? 0);
    }
    if (e.n > allowed) out.push(`${e.f}|${e.src}|${e.rule} ${tip} -> ${e.n}`);
  }
  return out;
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
function* filesUnder(root, dir) {
  const abs = join(root, dir);
  if (!existsSync(abs)) return;
  for (const e of readdirSync(abs, { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) yield* filesUnder(root, rel);
    else yield rel;
  }
}

/**
 * Ruling SLOP-VENDORED-1. Returns the folder whose `unused-export` findings are waived, or { dir: null, why } when the exemption is not valid.
 * Valid only when: exactly one entry { rule: 'unused-export', path === foundation.lock.json "dir", reason, requires === the lock's parity test and it
 * exists }, AND every file the lock names under `dir` has the locked sha256, AND no file under `dir` is outside the lock.
 */
/** A lock-supplied relative path is data from the PR: reject absolute, backslash, empty and any `..` segment before it touches the file system. */
function safeRel(rel) {
  if (typeof rel !== 'string' || rel === '' || isAbsolute(rel) || rel.includes('\\') || rel.includes('\0')) return false;
  const n = posix.normalize(rel);
  return !(n === '..' || n.startsWith('../') || n.split('/').includes('..')) && !isAbsolute(n);
}
const inside = (parent, child) => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);

/**
 * True only when the merge base has the lock and the PR changed neither it nor anything under its vendored folder: `.mb-touched` is git's own list of
 * paths that differ between the merge base and the PR head, so "not listed" is byte-identical. No merge-base tree = false (the tip comparison stands).
 */
function vendoredUntouched(lockPath, mb) {
  if (!mb || !mb.paths.has('foundation.lock.json') || mb.touched.has('foundation.lock.json')) return false;
  let dir;
  try { dir = readJsonRegular(lockPath).dir; } catch { return false; }
  return safeRel(dir) && ![...mb.touched].some((p) => p === dir || p.startsWith(`${dir}/`));
}

/**
 * `baseRoot` (CI and the pre-push hook pass --base-root): the exemption is only trusted while the PR's foundation.lock.json is BYTE-IDENTICAL to the base
 * branch's. The lock is data the PR controls; read from the PR root alone, a PR could edit the lock and the vendored files together and waive its own
 * code. No base lock = nothing to trust = no exemption. A lock that DIFFERS is trusted only through verifyBump (Ruling SLOP-VENDORED-2, below): the
 * lock's tag must exist in the public foundation repo and every vendored byte must equal that tag's file, so the PR author controls nothing it is
 * judged by. `upstream(tag)` is injectable so tests need no network.
 *
 * `mb` (mergeBaseRef): "the PR changed the lock" is asked of the MERGE BASE, not of the tip. A branch cut before main bumped the foundation carries
 * the older lock without having touched it; against the tip that read as a downgrade and turned every vendored export into a finding.
 */
export function vendoredExemption(root, config = {}, baseRoot = null, upstream = fetchUpstream, mb = null) {
  const entries = config.ruleExemptions ?? [];
  if (entries.length === 0) return { dir: null, why: 'none configured' };
  const lockPath = join(root, 'foundation.lock.json');
  if (!existsSync(lockPath)) return { dir: null, why: 'no foundation.lock.json' };
  let note = '';
  if (baseRoot) {
    const baseLock = join(baseRoot, 'foundation.lock.json');
    if (!existsSync(baseLock)) return { dir: null, why: 'the base branch has no foundation.lock.json to trust' };
    if (!readFileSync(baseLock).equals(readFileSync(lockPath)) && !vendoredUntouched(lockPath, mb)) {
      // Ruling SLOP-VENDORED-2: a changed lock is trusted only as a genuine foundation bump, proven against the foundation repo, never against the PR's own lock
      const v = verifyBump(baseLock, lockPath, upstream);
      if (!v.ok) return { dir: null, why: `foundation.lock.json differs from the base branch's and is not a verified foundation bump (${v.why})` };
      note = v.note;
    }
  }
  let lock;
  try { lock = readJsonRegular(lockPath); } catch (e) { return { dir: null, why: String(e.message) }; }
  if (entries.length !== 1) return { dir: null, why: 'exactly one exemption is allowed' };
  const [x] = entries;
  if (x.rule !== 'unused-export') return { dir: null, why: `rule ${x.rule}: only unused-export may be exempted` };
  if (typeof x.reason !== 'string' || x.reason.trim().length < 10) return { dir: null, why: 'a real reason is required' };
  if (x.path !== lock.dir) return { dir: null, why: `path ${x.path} is not exactly the vendored folder ${lock.dir}` };
  // path safety: dir, parity and every entry stay inside the checkout (and entries under dir stay inside dir) before anything is stat'ed or read
  const rootAbs = resolve(root);
  if (!safeRel(lock.dir) || !inside(rootAbs, resolve(rootAbs, lock.dir))) return { dir: null, why: 'foundation.lock.json "dir" is not a safe path inside the repo' };
  const dirAbs = resolve(rootAbs, lock.dir);
  if (!safeRel(lock.parity) || !inside(rootAbs, resolve(rootAbs, lock.parity))) return { dir: null, why: 'foundation.lock.json "parity" is not a safe path inside the repo' };
  if (x.requires !== lock.parity || !existsSync(join(root, x.requires))) return { dir: null, why: 'the parity test is missing' };
  for (const rel of Object.keys(lock.files ?? {})) {
    if (!safeRel(rel)) return { dir: null, why: `foundation.lock.json entry ${JSON.stringify(rel)} is not a safe relative path` };
    const abs = resolve(rootAbs, rel);
    if (!inside(rootAbs, abs)) return { dir: null, why: `foundation.lock.json entry ${rel} escapes the repo` };
    if (rel.startsWith(`${lock.dir}/`) && !inside(dirAbs, abs)) return { dir: null, why: `foundation.lock.json entry ${rel} escapes ${lock.dir}` };
  }
  for (const [rel, want] of Object.entries(lock.files ?? {})) {
    if (!rel.startsWith(`${lock.dir}/`) && rel !== lock.parity) continue;
    const p = join(root, rel);
    if (!existsSync(p) || lstatSync(p).isSymbolicLink() || sha256(readFileSync(p)) !== want) return { dir: null, why: `${rel} does not byte-match the lock` };
  }
  for (const f of filesUnder(root, lock.dir)) if (!(f in (lock.files ?? {}))) return { dir: null, why: `${f} is not in the lock` };
  return { dir: lock.dir, why: '', note };
}

// ---- Ruling SLOP-VENDORED-2: a genuine foundation bump keeps the waiver -------------------------------------------------------------------------
export const FOUNDATION_REMOTE = 'https://github.com/Ebda-AI-Studio/ebda-foundation.git';
export const FOUNDATION_DEFAULT_BRANCH = 'main';
const TAG_RE = /^v\d+\.\d+\.\d+$/;
const UPSTREAM_PATHS = ['packages/foundation', 'vectors', 'legal', 'ops', 'parity'];
/** -1 / 0 / 1 comparing two vX.Y.Z tags numerically (the caller has already matched TAG_RE) */
export const cmpTag = (a, b) => {
  const [x, y] = [a, b].map((t) => t.slice(1).split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
};
const firstLine = (e) => String(e?.stderr || e?.message || e).trim().split('\n')[0].slice(0, 200);
const upstreamCache = new Map();

/**
 * Default upstream resolver: the foundation repo at `tag`, fetched from github.com (public, no token). Returns
 * { commit, onDefaultBranch, files: Map<repo path, Buffer> } for the paths a vendor sync reads, or THROWS (the caller turns every throw into
 * "waiver off": fail closed). Two throwaway repos in a temp dir: a blobless one (history only) proves the tag's commit is reachable from the default
 * branch; a depth-1 one reads the file bytes. Nothing from the fetched tree is executed. A tag name is matched against TAG_RE before it reaches git.
 */
export function fetchUpstream(tag, opts = {}) {
  // `opts` is a test seam (a local bare repo as the remote, a hook between the two fetches); the CLI never passes it, so CI always uses the github.com remote over https
  const { remote = FOUNDATION_REMOTE, protocol = 'https', afterDataFetch = null, cache = upstreamCache } = opts;
  if (!TAG_RE.test(tag)) throw new Error(`tag ${JSON.stringify(tag)} is not vX.Y.Z`);
  if (cache.has(tag)) return cache.get(tag);
  const tmp = mkdtempSync(join(tmpdir(), 'pq-upstream-'));
  const git = (cwd, args, opts = {}) => execFileSync('git', ['-c', 'credential.helper=', '-c', 'protocol.allow=never', '-c', `protocol.${protocol}.allow=always`, '-C', cwd, ...args],
    { encoding: opts.buf ? 'buffer' : 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1' }, ...opts.exec });
  try {
    const hist = join(tmp, 'hist');
    const data = join(tmp, 'data');
    execFileSync('git', ['init', '-q', hist]); execFileSync('git', ['init', '-q', data]);
    const ref = `refs/tags/${tag}`;
    try { git(data, ['fetch', '-q', '--depth', '1', '--no-tags', remote, `+${ref}:${ref}`]); }
    catch (e) { // only git's own "no such ref" answer means the tag is absent; any other failure is the network and is reported as such
      if (/couldn't find remote ref/i.test(String(e?.stderr))) { const err = new Error(`tag ${tag} not found`); err.code = 'NO_TAG'; throw err; }
      throw e;
    }
    const commit = git(data, ['rev-parse', `${ref}^{commit}`]).trim();
    if (afterDataFetch) afterDataFetch();
    git(hist, ['fetch', '-q', '--filter=blob:none', '--no-tags', remote, `+refs/heads/${FOUNDATION_DEFAULT_BRANCH}:refs/remotes/origin/${FOUNDATION_DEFAULT_BRANCH}`, `+${ref}:${ref}`]);
    if (git(hist, ['rev-parse', `${ref}^{commit}`]).trim() !== commit) throw new Error('the tag moved between the two fetches');
    let onDefaultBranch = true;
    try { git(hist, ['merge-base', '--is-ancestor', commit, `refs/remotes/origin/${FOUNDATION_DEFAULT_BRANCH}`]); } catch { onDefaultBranch = false; }
    const files = new Map();
    for (const line of git(data, ['ls-tree', '-r', '-z', '--full-tree', commit, '--', ...UPSTREAM_PATHS]).split('\0').filter(Boolean)) {
      const m = /^(\d{6}) blob ([0-9a-f]{40})\t(.+)$/s.exec(line);
      if (!m || m[1] === '120000') throw new Error(`unexpected tree entry in the foundation at ${tag}`); // a symlink or submodule: refuse
      files.set(m[3], git(data, ['cat-file', 'blob', m[2]], { buf: true }));
    }
    const up = { commit, onDefaultBranch, files };
    cache.set(tag, up);
    return up;
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

/**
 * What `ebda-foundation sync` (lib/foundation.mjs) would have written into a consumer, as consumer path -> sha256, computed from the upstream tree alone.
 * Mirrors sync(): package.json is rewritten (no "type", foundationCommit, exports minus ./src/), packages/foundation/src minus tests, vectors/, legal/ go under
 * `dir`; ops scripts are flat files from ops/ under `opsDir` (the lock decides WHICH of them, each must exist upstream); parity/foundation-parity.test.ts is `parity`.
 */
export function expectedVendored(up, lock) {
  const out = new Map();
  const get = (p) => { const b = up.files.get(p); if (!b) throw new Error(`${p} does not exist in the foundation at ${lock.tag}`); return b; };
  const { type: _type, ...pkg } = JSON.parse(get('packages/foundation/package.json').toString('utf8'));
  const exp = Object.fromEntries(Object.entries(pkg.exports).map(([k, v]) => [k, v.replace('./src/', './')]));
  out.set(`${lock.dir}/package.json`, sha256(Buffer.from(JSON.stringify({ ...pkg, foundationCommit: up.commit, exports: exp }, null, 2) + '\n')));
  for (const [p, buf] of up.files) {
    if (p.startsWith('packages/foundation/src/') && !/\.test\.tsx?$/.test(p)) out.set(`${lock.dir}/${p.slice('packages/foundation/src/'.length)}`, sha256(buf));
    else if (p.startsWith('vectors/') || p.startsWith('legal/')) out.set(`${lock.dir}/${p}`, sha256(buf));
  }
  if (lock.opsDir) for (const k of Object.keys(lock.files)) if (k.startsWith(`${lock.opsDir}/`)) {
    const name = k.slice(lock.opsDir.length + 1);
    if (name.includes('/')) throw new Error(`ops entry ${k} is not a flat file`);
    out.set(k, sha256(get(`ops/${name}`)));
  }
  out.set(lock.parity, sha256(get('parity/foundation-parity.test.ts')));
  return out;
}

/**
 * Ruling SLOP-VENDORED-2. A PR whose foundation.lock.json differs from the base's keeps the unused-export waiver for the vendored folder only when ALL hold,
 * each judged from the BASE lock and the public foundation repo (never from the PR's own lock alone):
 *  a. the lock names a vX.Y.Z tag that exists upstream (`upstream(tag)` resolves it); any failure to resolve = off (fail closed);
 *  b. the tag's commit is the lock's commit and is reachable from the foundation default branch;
 *  c. the tag is not older than the base lock's tag (no downgrade);
 *  d. dir, parity and opsDir are the base lock's (the PR cannot repoint the waived folder);
 *  e. the lock names exactly the files a sync of that tag writes, each with the sha256 of the upstream file (package.json: of the rewritten file): no file
 *     the foundation lacks, none missing. The caller then still checks the bytes on disk against the lock and that nothing under dir is outside it.
 * Only rule and folder of the config entry are waived, as before. Returns { ok, why, note }.
 */
export function verifyBump(baseLockPath, lockPath, upstream = fetchUpstream) {
  const no = (why) => ({ ok: false, why });
  let base; let lock;
  try { base = readJsonRegular(baseLockPath); lock = readJsonRegular(lockPath); } catch (e) { return no(String(e.message)); }
  if (!TAG_RE.test(base?.tag ?? '')) return no('the base lock has no vX.Y.Z tag to compare with');
  if (!TAG_RE.test(lock?.tag ?? '')) return no(`the lock tag ${JSON.stringify(lock?.tag)} is not vX.Y.Z`);
  if (cmpTag(lock.tag, base.tag) < 0) return no(`downgrade ${base.tag} -> ${lock.tag}`);
  for (const k of ['dir', 'parity', 'opsDir']) if (lock[k] !== base[k]) return no(`lock "${k}" changed from the base's (${JSON.stringify(base[k])} -> ${JSON.stringify(lock[k])})`);
  if (!/^[0-9a-f]{40}$/.test(lock.commit ?? '')) return no('the lock commit is not a 40-hex sha');
  const files = lock.files;
  if (!files || typeof files !== 'object' || Array.isArray(files) || Object.values(files).some((v) => typeof v !== 'string')) return no('the lock "files" is not a path -> sha256 map');
  let up;
  try { up = upstream(lock.tag); } catch (e) { return no(e?.code === 'NO_TAG' ? `tag ${lock.tag} does not exist in the foundation repo` : `the foundation repo could not be reached or read: ${firstLine(e)}`); }
  if (!up || up.commit !== lock.commit) return no(`lock commit ${lock.commit.slice(0, 9)} is not the foundation's ${lock.tag} commit ${String(up?.commit).slice(0, 9)}`);
  if (up.onDefaultBranch !== true) return no(`${lock.tag} is not reachable from the foundation ${FOUNDATION_DEFAULT_BRANCH} branch`);
  let want;
  try { want = expectedVendored(up, lock); } catch (e) { return no(firstLine(e)); }
  for (const [p, h256] of want) {
    if (!(p in files)) return no(`${p} is missing from the lock`);
    if (files[p] !== h256) return no(`${p} does not match the foundation at ${lock.tag}`);
  }
  for (const p of Object.keys(files)) if (!want.has(p)) return no(`${p} is in the lock but not in the foundation at ${lock.tag}`);
  return { ok: true, why: '', note: `foundation bump ${base.tag} -> ${lock.tag} verified against the foundation repo (${up.commit.slice(0, 9)}, ${want.size} files); the vendored unused-export waiver stays on` };
}

export function compare(current, baselineIds) {
  const base = new Set(baselineIds);
  return {
    added: [...current.keys()].filter((id) => !base.has(id)),
    stale: [...base].filter((id) => !current.has(id)),
  };
}

function main() {
  const a = process.argv.slice(2);
  const arg = (k, d) => (a.includes(k) ? a[a.indexOf(k) + 1] : d);
  const root = arg('--root', process.cwd());
  const baseRoot = arg('--base-root', null);
  const readCfg = (dir) => (existsSync(join(dir, '.pr-quality.json')) ? readJsonRegular(join(dir, '.pr-quality.json')) : null);
  const cfgPath = arg('--config', join(root, '.pr-quality.json'));
  const config = (baseRoot && readCfg(baseRoot)) || (existsSync(cfgPath) ? readJsonRegular(cfgPath) : {});
  const basePath = arg('--baseline', join(root, config.baseline ?? '.pr-quality-baseline.json'));
  // the exemption is judged ONCE per run (a hung network must not cost the 120 s fetch timeouts twice); scan and the baseline filter share the result
  const exemption = vendoredExemption(root, config, baseRoot, fetchUpstream, mergeBaseRef(arg('--merge-base-root', null)));
  const current = scan({ root, config, baseRoot, exemption });
  if (a.includes('--list')) { for (const d of current.values()) console.log(d); console.log(`${current.size} violation(s)`); return; }
  // SLOP-VENDORED-1: ids the active exemption waives are ignored on BOTH sides (an old baseline entry for a waived vendored export is
  // neither "fixed but still listed" nor needed), so the exemption never forces every later PR to rewrite the baseline.
  const waivedDir = exemption.dir;
  const waivedId = (id) => !!waivedDir && id.startsWith('unused-export|') && id.split('|')[1].startsWith(`${waivedDir}/`);
  const rawBaseline = existsSync(basePath) ? readJsonRegular(basePath).ids ?? [] : null;
  const baseline = rawBaseline === null ? null : rawBaseline.filter((id) => !waivedId(id));
  if (baseline === null && !a.includes('--update')) { console.error(`slop-guard: no baseline at ${basePath}; create it once with --update --init`); process.exit(1); }
  const { added, stale } = compare(current, baseline ?? []);
  const strictStale = a.includes('--strict-stale') || process.env.RATCHET_STRICT_STALE === '1';
  if (a.includes('--update')) {
    if (added.length && !(baseline === null && a.includes('--init'))) { console.error(`slop-guard: refusing to update: ${added.length} NEW violation(s) would enter the baseline (it can only shrink):`); for (const id of added) console.error(`  ${current.get(id)}`); process.exit(1); }
    writeFileSync(basePath, JSON.stringify({ note: 'ids of known violations; may only shrink (ci/pr-quality/slop-guard.mjs)', ids: [...current.keys()].sort() }, null, 1) + '\n');
    console.log(`slop-guard: baseline ${baseline === null ? 'created' : 'shrunk'}: ${current.size} id(s)`);
    return;
  }
  let bad = 0;
  for (const id of added) { console.error(`slop-guard: NEW ${current.get(id)}`); bad++; }
  for (const id of stale) {
    if (strictStale) { console.error(`slop-guard: FIXED but still in the baseline: ${id}  (run: node ${relative(root, process.argv[1])} --update)`); bad++; }
    else console.log(`slop-guard: notice: FIXED but still in the baseline (the nightly baseline-shrink job removes it): ${id}`);
  }
  if (baseRoot) {
    const bpRel = config.baseline ?? '.pr-quality-baseline.json';
    const bp = join(baseRoot, bpRel);
    const mb = mergeBaseRef(arg('--merge-base-root', null));
    const mbp = mb && join(mb.dir, bpRel);
    const MB = new Set(mbp && existsSync(mbp) ? (readJsonRegular(mbp).ids ?? []).filter((id) => !waivedId(id)) : []);
    // an id absent from the TIP is allowed only when the PR left it unchanged since the merge-base (in it, source file untouched)
    const unchanged = (id) => { const src = mb && sourceOfId(id, mb); return MB.has(id) && !!src && !mb.touched.has(src); };
    if (existsSync(bp)) {
      const B = new Set((readJsonRegular(bp).ids ?? []).filter((id) => !waivedId(id)));
      // RATCHET-ADDONLY-1: the PR's own baseline copy is not judged. An id it holds that the base lacks is harmless unless it is a real
      // current violation, and that case is the NEW-vs-base check below (it fails there with the same merge-base exception).
      for (const id of current.keys()) if (!B.has(id) && !unchanged(id)) { console.error(`slop-guard: NEW vs the base branch's baseline: ${current.get(id)}`); bad++; }
    }
    for (const g of eslintGrowth(root, baseRoot, config.roots, mb)) { console.error(`slop-guard: eslint suppressions grew vs the base branch (they can only shrink): ${g}`); bad++; }
  }
  if (bad) {
    if (added.length) console.error('Fix the new violation, or justify it inline with  pq-allow(<rule>): <reason>');
    process.exit(1);
  }
  console.log(`slop-guard: ok (${current.size} known violation(s), none new)`);
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
