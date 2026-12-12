// The repair pass (Ruling AI-REVIEW-REPAIR-1). A review that cannot be READ is not a review that found something:
// the model answers prose, a fenced block, or JSON that misses the contract, and review.mjs then fails the step closed.
// On a risky path that is a blocked PR with no finding in it - the same cost as a real critical, for a formatting slip.
//
// Two modes, run either side of one extra `claude -p` call in the workflow:
//   plan  - read the first answer. If it is already a valid contract, say `repair=no` and stop (the normal path).
//           Otherwise write the repair prompt: the same rules, the model's own answer, the parse error, and one
//           instruction - re-emit the SAME findings as JSON. It is a formatting retry, never a second review.
//   adopt - read the repair answer. If it does not parse, fail. If it parses but its findings DIFFER from what the
//           first answer can be read to contain, fail as unstable: a verdict that moves between two calls is not a
//           verdict, and the parent rule is that the repair may fix readability only, never the finding.
//
// It never decides pass: it either hands review.mjs a parseable answer or exits non-zero, which is fail-closed.
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRATCH = process.env.RUNNER_TEMP || tmpdir();
const CLAUDE_OUTPUT = process.env.CLAUDE_OUTPUT || join(SCRATCH, 'claude-out.json');
const REPAIR_OUTPUT = process.env.REPAIR_OUTPUT || join(SCRATCH, 'claude-repair.json');
const REPAIR_PROMPT = process.env.REPAIR_PROMPT || join(SCRATCH, 'repair-prompt.txt');
const FIRST_ANSWER = join(SCRATCH, 'first-answer.json');
const PROMPT = join(process.cwd(), '.github/ai-review/prompt.md');

/** The CLI's JSON envelope, then its .result text. Throws with a readable reason. */
function modelText(path) {
  let envelope;
  try {
    envelope = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new Error(`could not read the CLI output: ${e.message}`);
  }
  const text = typeof envelope === 'string' ? envelope : envelope.result;
  if (!text) throw new Error('the model result was empty');
  return text;
}

/** Same tolerance review.mjs applies: a fenced block, or the outermost {...}. */
function extractJson(s) {
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : s;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  return candidate.slice(start, end + 1);
}

const parse = text => {
  const result = JSON.parse(extractJson(text));
  if (!result || !Array.isArray(result.findings)) throw new Error('the JSON has no findings array');
  return result;
};

/** A stable identity for a finding: what it points at and how bad it says it is. Prose is not part of it. */
const key = f => `${f.file || '?'}:${f.line || '?'}:${f.severity || '?'}:${f.category || '?'}`;
const keysOf = findings => [...new Set(findings.map(key))].sort();

/**
 * What the first answer can be read to contain, without parsing it as the contract. Every finding carries
 * `"file"` and `"severity"` in the contract, so a raw object per finding is recoverable from the text; when
 * nothing is recoverable the first answer tells us nothing and the stability check cannot run.
 */
function recoverFindings(text) {
  const out = [];
  const re = /\{[^{}]*"severity"\s*:\s*"([a-z]+)"[^{}]*\}/g;
  for (const m of text.matchAll(re)) {
    const file = /"file"\s*:\s*"([^"]*)"/.exec(m[0])?.[1] ?? '?';
    const line = /"line"\s*:\s*(\d+)/.exec(m[0])?.[1] ?? '?';
    const category = /"category"\s*:\s*"([^"]*)"/.exec(m[0])?.[1] ?? '?';
    out.push({ file, line: line === '?' ? '?' : Number(line), severity: m[1], category });
  }
  return out;
}

function say(line) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${line}\n`);
}
function summary(md) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`);
}

const mode = process.argv[2];

if (mode === 'plan') {
  let text;
  try {
    text = modelText(CLAUDE_OUTPUT);
  } catch (e) {
    // No answer at all is not a formatting slip: that is the timeout/crash path, which already retries in the workflow.
    console.log(`repair: not attempted (${e.message})`);
    say('repair=no');
    process.exit(0);
  }
  try {
    parse(text);
    console.log('repair: not needed, the first answer is a valid contract');
    say('repair=no');
    process.exit(0);
  } catch (e) {
    const recovered = recoverFindings(text);
    writeFileSync(
      FIRST_ANSWER,
      JSON.stringify({ extractable: recovered.length > 0, findings: recovered })
    );
    const tail = text.length > 8000 ? `${text.slice(0, 8000)}\n[...cut]` : text;
    writeFileSync(
      REPAIR_PROMPT,
      `${readFileSync(PROMPT, 'utf8')}

---

Your previous answer to the diff above could not be read: ${e.message}.

Here is that answer, verbatim:

<previous_answer>
${tail}
</previous_answer>

Re-emit the SAME findings as ONE JSON object and nothing else, in exactly this shape:

{"summary": "<one or two sentences>", "findings": [{"file": "<path from the diff>", "line": <number>, "severity": "critical|warning|info", "category": "<short label>", "comment": "<the finding>"}]}

Rules for this answer: do not re-analyse the diff, do not add a finding, do not remove one, do not change a severity. If your previous answer contained no finding, answer {"summary": "<what you said>", "findings": []}.
`
    );
    console.log(
      `repair: the first answer was unreadable (${e.message}); repair prompt written, ${recovered.length} finding(s) recovered for the stability check`
    );
    say('repair=yes');
    process.exit(0);
  }
}

if (mode === 'adopt') {
  let repaired;
  try {
    repaired = parse(modelText(REPAIR_OUTPUT));
  } catch (e) {
    console.error(
      `::error::the repair answer could not be read either (${e.message}); the review could not be completed`
    );
    summary(
      `### AI review\n\nThe review could not be completed: the model's first answer and its repair answer were both unreadable (${e.message}). This is not a finding about the code.\n`
    );
    process.exit(1);
  }

  let first = { extractable: false, findings: [] };
  try {
    first = JSON.parse(readFileSync(FIRST_ANSWER, 'utf8'));
  } catch {
    /* no first-answer file: nothing to compare against */
  }
  if (first.extractable) {
    const before = keysOf(first.findings);
    const after = keysOf(repaired.findings);
    const added = after.filter(k => !before.includes(k));
    const dropped = before.filter(k => !after.includes(k));
    if (added.length || dropped.length) {
      console.error(
        `::error::the repair answer changed the findings (added: ${added.join(', ') || 'none'}; dropped: ${dropped.join(', ') || 'none'}); a verdict that moves between two calls is not a verdict`
      );
      summary(
        `### AI review\n\nThe review could not be completed: the repair answer did not match the first answer (added: ${added.join(', ') || 'none'}; dropped: ${dropped.join(', ') || 'none'}). This is not a finding about the code.\n`
      );
      process.exit(1);
    }
  }

  // Hand review.mjs an envelope it already knows how to read, so nothing downstream changes shape.
  writeFileSync(CLAUDE_OUTPUT, JSON.stringify({ result: JSON.stringify(repaired) }));
  console.log(
    `repair: adopted the repaired answer (${repaired.findings.length} finding(s), ${first.extractable ? 'identical to the first answer' : 'first answer had no recoverable finding'})`
  );
  say('repaired=yes');
  process.exit(0);
}

console.error(`repair.mjs: unknown mode ${mode ?? '(none)'} - use plan or adopt`);
process.exit(2);
