/**
 * The last look at an answer BEFORE the engine's output rails (round 3, live test 2026-12-07). The rails (done claims, binding claims, screen labels,
 * links) are right to distrust a piece of text, but they cut the piece out of its sentence: "The status will read  while it is checked", "reachable
 * at .", a list that starts at its second step. The vendored engine is never edited here, so this module runs the SAME exported rails as a dry run on
 * every sentence, and hands the engine a text its rails have nothing left to cut from. The rails still run afterwards and stay the authority.
 *
 * A sentence a rail would touch is (a) written so that it passes, only when what it says is backed by this turn's guide or store data, or (b) dropped
 * whole. `damaged` = what was dropped was the substance (the opening sentence, a numbered step): the guard then asks the model once more, and after
 * that gives the guide's own steps or an honest short sentence, never the remains.
 */
import {
  allowLinks,
  checkBindingClaims,
  renderReply,
  stripDoneClaims,
  type BindingSource,
  type HelpHit,
  type RegistryView,
  type ToolSpec,
} from '@ebda/shared/smart-layer';
import { foldArabic } from '@ebda/shared/smart-layer';
import { aboutPlansOrTerms } from './tidy-segments';

type Locale = 'ar' | 'en';
type TurnEvidence = {
  question: string;
  hits: HelpHit[];
  /** Guide text of this turn: the retrieved articles and every help_search result. */
  guides: string;
  /** Store-data and typed-source tool results (what the engine's claim rail accepts), and the typed ones alone. */
  facts: string[];
  typedFacts: string[];
  hasPreview: boolean;
};
type FinishDeps = {
  registry: RegistryView;
  sources: BindingSource[];
  domains: string[];
  /** A sentence that names or links a screen this shop does not have (deferred-screens.ts). */
  hides?: (sentence: string) => boolean;
  /** Extra store figures for THIS sentence only, as ordinary facts: they never back a billing or legal claim (customer-figures.ts). */
  alsoFacts?: (sentence: string) => string[];
};
export type Finished = { text: string; damaged: boolean };

type Msg = Record<string, unknown>;
const HELP_TOOL = 'help_search';
const unfence = (s: string): string => /<untrusted[^>]*>([\s\S]*)<\/untrusted>/.exec(s)?.[1] ?? '';

/** What this turn may rely on, read from the request the engine built (loop.ts): the guides under the question and the tool results after it. */
export function evidenceOf(
  messages: Msg[],
  question: string,
  trustOf: (tool: string) => ToolSpec['resultTrust'] | undefined
): TurnEvidence {
  const hits: HelpHit[] = [];
  const ev: TurnEvidence = {
    question,
    hits,
    guides: '',
    facts: [],
    typedFacts: [],
    hasPreview: false,
  };
  for (const m of messages) {
    if (typeof m.content !== 'string') continue;
    if (m.role === 'user') {
      const block = /\nHelp articles \(cite[^\n]*\n([\s\S]*)$/.exec(m.content)?.[1] ?? '';
      for (const h of block.matchAll(
        /^\[([^\]\s]+)\] ([^\n]*)\n<untrusted kind="help"[^>]*>([\s\S]*?)<\/untrusted>/gm
      )) {
        hits.push({
          articleId: h[1]!,
          title: h[2]!,
          url: 'https://help.ebda.app/',
          appPath: null,
          text: h[3]!,
          score: 1,
        });
        ev.guides += `\n${h[2]}\n${h[3]}`;
      }
    } else if (m.role === 'tool') {
      if (/"status"\s*:\s*"preview_ready"/.test(m.content)) ev.hasPreview = true;
      const body = unfence(m.content);
      if (!body) continue; // an error, never evidence
      const trust = trustOf(String(m.name));
      if (m.name === HELP_TOOL) ev.guides += `\n${body.replace(/\\n/g, '\n').replace(/\\"/g, '"')}`;
      if (trust === 'untrusted' || !trust) continue;
      ev.facts.push(body);
      if (trust === 'typed-source') ev.typedFacts.push(body);
    }
  }
  return ev;
}

const words = (s: string): string =>
  ` ${foldArabic(s)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()} `;
/** The whole phrase stands in the text, on word borders. */
const says = (text: string, phrase: string): boolean => {
  const p = words(phrase);
  return p.trim() !== '' && words(text).includes(p);
};

/** The merchant asks for a change: nothing in the answer may then be read as a report of it. */
const CHANGE_AR =
  /(?:^|\s)(?:و|ف)?(?:غير|غيرلي|عدل|امسح|احذف|الغي|الغ|ابعت|ضيف|اضف|فعل|وقف|اعمل|اعملي|نفذ|حدث|خلي|زود|نزل|شيل)(?:لي|ه|ها)?(?=\s|$)/;
const CHANGE_EN =
  /\b(?:change|update|delete|remove|send|apply|create|rename|set|add|enable|disable|cancel|make|mark)\b/i;
const CHANGE_FRANCO =
  /\b(?:ghayar|ghayyar|3adel|3addel|emsa7|e7zef|elghy|el8y|eb3at|deef|fa3el|e3mel|5aly|khaly)\b/i;
const HOW_TO =
  /\bhow (?:do|can|to|should)\b|\bsteps?\b|\bwhere (?:do|can)\b|(?:^|\s)(?:ازاي|كيف|خطوات|منين)(?=\s|$)|\b(?:ezay|ezzay|izay|ezai|azay)\b/i;
export const isHowTo = (q: string): boolean => HOW_TO.test(foldArabic(q));
export const asksForChangeNow = (q: string): boolean =>
  !isHowTo(q) &&
  !/\bhow (?:many|much)\b/i.test(q) &&
  (CHANGE_AR.test(foldArabic(q)) || CHANGE_EN.test(q) || CHANGE_FRANCO.test(q));

const PRESS =
  /\b(?:press|click|tap|select|choose|hit|button|tab|menu)\b|(?:^|\s)و?(?:اضغط|دوس|ادوس|تدوس|اختار|اختر|زرار|زر|تبويب)(?=\s|$)/i;

/** A quoted phrase no screen carries: the words stay (without the quotes) only when the guide or the store data says them; an invented button never does. */
function unquote(s: string, inner: string, ev: TurnEvidence): string | null {
  const known =
    says(ev.guides, inner) ||
    ev.facts.some(f => says(f, inner)) ||
    // the merchant's own word (another store's name) may be repeated, but never as something to press
    (says(ev.question, inner) && !PRESS.test(foldArabic(s)));
  if (!known) return null;
  const at = [`«${inner}»`, `“${inner}”`, `"${inner}"`].find(q => s.includes(q));
  return at ? s.replace(at, () => inner) : null;
}

const numbersIn = (s: string): string[] =>
  (foldArabic(s).match(/\d+(?:[.,]\d+)*/g) ?? []).map(n => n.replace(/,/g, ''));
const RECORD_NOUN = /طلب|اوردر|مبيعات|عميل|عملاء|\borders?\b|\bsales\b|\bcustomers?\b/i;
/**
 * "النهارده اتعمل 12 طلب" (12 orders were made today) reads to the engine like "I did it" and became "nothing has been changed yet". It is a REPORT when
 * a store read of this turn holds every number in it, it speaks of orders or customers, there is no "I", and the merchant did not ask for a change.
 * A subordinate clause ("once the record has been added") never claims anything.
 */
function plainReport(s: string, ev: TurnEvidence): string | null {
  const sub = s
    .replace(
      /\b((?:once|after|when|until|if|before|as soon as)\b[^.,;]*?\b)(has|have) been\b/gi,
      (_m, a: string, v: string) => `${a}${v.toLowerCase() === 'has' ? 'is' : 'are'}`
    )
    .replace(
      /((?:^|\s)(?:لما|لمّا|بعد ما|أول ما|اول ما|لحد ما|لو|قبل ما)\s[^.،؛,]*?\s?)ات(?=(?:غير|عدل|مسح|حذف|بعت|ضاف|فعل|حدث|نفذ|عمل))/g,
      '$1يت'
    );
  if (sub !== s) return sub;
  if (asksForChangeNow(ev.question) || !ev.facts.length || !RECORD_NOUN.test(foldArabic(s)))
    return null;
  if (/\bi(?:'ve| have|'m)?\b/i.test(s)) return null;
  const nums = numbersIn(s);
  const held = new Set(ev.facts.flatMap(numbersIn));
  if (!nums.length || !nums.every(n => held.has(n))) return null;
  const out = s
    .replace(/(^|\s)اتعمل(ت|وا)?(?=\s|$|[.،!؟])/g, '$1اتسجل$2')
    .replace(/(^|\s)تم(?:ت)?\s+(?:إنشاء|انشاء)(?=\s)/g, '$1اتسجل')
    .replace(/\b(?:has|have) been (?:created|added)\b/gi, 'came in');
  return out === s ? null : out;
}

const STRONG_PROMISE =
  /always|never|no fee|guarantee|full refund|free of charge|money back|any ?time|subscription|\bplan\b|مفيش|ممنوع|مضمون|هنرجع|هترجع|بنرجع|ضمان|اشتراك|باقه|فلوسك|في اي وقت/i;
/** "You can print the invoice from the order page" was dropped as a billing promise. An instruction the guide gives is written as an instruction; a promise is not. */
function asInstruction(s: string, ev: TurnEvidence): string | null {
  const f = foldArabic(s);
  if (STRONG_PROMISE.test(f) || numbersIn(s).length) return null;
  const toks = [...new Set(words(s).trim().split(' '))].filter(
    w => w.length > 3 && !/^(?:your|from|with|this|that|then|هتقدر|تقدر)$/.test(w)
  );
  const guide = words(ev.guides);
  const backed = toks.filter(w => guide.includes(` ${w}`)).length;
  if (toks.length < 2 || backed / toks.length < 0.7) return null;
  const out = s
    .replace(
      /(?:^|(?<=[,;:]\s))you (?:can|will) (?:also )?([a-z])/gi,
      (m, c: string, at: number) => (at === 0 ? c.toUpperCase() : c)
    )
    .replace(/\byou can\b/gi, 'you may')
    .replace(/(^|\s)(و?)ه?تقدر(?=\s)/g, '$1$2ممكن')
    .replace(/(^|\s)(و?)ينفع(?=\s)/g, '$1$2ممكن');
  return out === s ? null : out;
}

const hostIn = (url: string): string =>
  url
    .replace(/^https?:\/\//i, '')
    .replace(/[.,;:!?)،؛]+$/, '')
    .replace(/\/$/, '');
/** An example address the guide itself gives is written as plain words (no link); any other foreign address takes its sentence with it. */
function plainAddress(s: string, ev: TurnEvidence): string | null {
  let ok = true;
  const out = s
    .replace(/(?<!!)\[([^\]]+)\]\((\/[^)\s]*)\)/g, '$1') // a guide's own relative link: its words
    .replace(/https?:\/\/[^\s<>[\]"'«»]+/gi, url => {
      const host = hostIn(url);
      if (!/[/?#@]/.test(host) && ev.guides.toLowerCase().includes(host.toLowerCase()))
        return `${host}${/[.,;:!?)،؛]+$/.exec(url)?.[0] ?? ''}`;
      ok = false;
      return url;
    });
  return ok && out !== s ? out : null;
}

/** An interpolation with nothing in it; see ai-guard `hasEmptySlot` (passed in, so the two checks cannot differ). */
type SlotCheck = (s: string) => boolean;

/** One sentence: as it is, written so that it passes, or null (drop it whole). */
function settle(
  s0: string,
  d: FinishDeps,
  ev: TurnEvidence,
  locale: Locale,
  slot: SlotCheck,
  inList: boolean
): string | null {
  if (d.hides?.(s0)) return null;
  let s = s0;
  for (let i = 0; i < 8; i++) {
    if (slot(s)) return null;
    let next: string | null;
    const label = renderReply(s, d.registry, locale, ev.hits).removed[0];
    const done = !ev.hasPreview && stripDoneClaims(s, false, locale).removed > 0;
    if (label?.startsWith('label:')) next = unquoteAny(s, label.slice(6), ev);
    else if (label?.startsWith('help:') || label?.startsWith('cap:')) {
      // a pointer nobody gave: it may go alone only from the end of a full sentence
      const without = s.replace(`[[${label}]]`, '').replace(/\(\s*\)/g, '');
      next = DANGLING.test(without) ? null : without.replace(/[ \t]+([.,،])/g, '$1');
    } else if (label) next = null;
    else if (done) {
      next = plainReport(s, ev);
      // a real "I changed it" stays for the engine, which replaces it by "nothing has been changed yet": a whole, true sentence
      if (next === null) return s;
    } else if (allowLinks([{ kind: 'text', text: s }], d.domains).removed.length)
      next = plainAddress(s, ev);
    else {
      const facts = [...ev.facts, ...(d.alsoFacts?.(s) ?? [])];
      const claim = checkBindingClaims(s, d.sources, facts, ev.typedFacts).removed[0];
      if (!claim) return s;
      next = claim.reason === 'policy_term' ? asInstruction(s, ev) : null;
      // asked about our plans, prices or terms: the engine's pointer to that page IS the honest answer, a whole sentence (in a list it would drop the step)
      if (next === null && !inList && aboutPlansOrTerms(ev.question)) return s;
    }
    if (next === null || next === s) return null;
    s = next;
  }
  return null;
}
/** renderReply reports the label trimmed; the quotes may hold spaces. */
function unquoteAny(s: string, inner: string, ev: TurnEvidence): string | null {
  return unquote(s.replace(/([«“"])[ \t]+/g, '$1').replace(/[ \t]+([»”])/g, '$1'), inner, ev);
}

const DANGLING =
  /(?:\b(?:at|to|in|on|see|here|from|for|is|the|open|guide|page|reads?|named|called|per|via|under)|(?:^|\s)(?:في|من|على|هنا|شوف|افتح|اسمه|اسمها|حسب|الدليل ده|الصفحة دي))\s*[:：]?\s*[.,،!?؟]*\s*$/iu;
/** A sentence that only makes sense after the one before it. */
const LEANS =
  /^(?:alternatively|otherwise|or|also|then|instead|after that|it|this|that|these|but|however)\b|^(?:أو|او|وكمان|كمان|وبعدين|بعدين|بعد كده|بدل كده|وإلا|والا|لكن|بس|وده|ودي|ده|دي)(?=[\s،,])/iu;
const LEANS_HARD =
  /^(?:alternatively|otherwise|or|instead|after that)\b|^(?:أو|او|بدل كده|وإلا|والا|بعد كده)(?=[\s،,])/iu;
const ITEM = /^(\s*)(\p{Nd}+[.)]|[-*•])(\s+)(.*)$/u;
const ENDS = /[.!?؟:：;؛)\]»”"]\s*$/;

/** Sentences, joined back by ''. Not after a decimal, an abbreviation or inside [[...]]. */
function split(s: string): string[] {
  return s.split(/(?<=[.!?؟])(?<!\b(?:e\.g|i\.e|etc|vs|no)\.)(?=\s)/i).filter(x => x !== '');
}

/**
 * `truncated`: the model ran out of room, so the last sentence may be half a sentence (or half a word).
 */
export function finishAnswer(
  text: string,
  d: FinishDeps,
  ev: TurnEvidence,
  locale: Locale,
  slot: SlotCheck,
  truncated = false
): Finished {
  let damaged = false;
  const lines = text.split('\n');
  type Line = { out: string; kind: 'blank' | 'num' | 'bullet' | 'text'; lost: boolean };
  const firstText = lines.findIndex(l => l.trim());
  const done: Line[] = lines.map((line, i) => {
    if (!line.trim()) return { out: '', kind: 'blank', lost: false };
    const m = ITEM.exec(line);
    const kind = !m ? 'text' : /^[-*•]$/.test(m[2]!) ? 'bullet' : 'num';
    const parts = split(m ? m[4]! : line);
    if (truncated && i === lines.length - 1 && !ENDS.test(parts[parts.length - 1] ?? '')) {
      parts.pop();
      if (kind === 'num' && !parts.length) damaged = true;
    }
    const kept: string[] = [];
    let gap = false;
    parts.forEach((p, k) => {
      const body = p.trim();
      const lead = p.slice(0, p.indexOf(body));
      // what leaned on a dropped sentence goes with it
      const ok =
        gap && LEANS.test(body) ? null : settle(body, d, ev, locale, slot, kind !== 'text');
      if (ok === null) {
        gap = true;
        if (k === 0 && (kind === 'num' || i === firstText)) damaged = true;
        return;
      }
      gap = false;
      kept.push(kept.length ? `${lead || ' '}${ok}` : ok);
    });
    if (!kept.length) return { out: '', kind, lost: true };
    return { out: m ? `${m[1]}${m[2]}${m[3]}${kept.join('')}` : kept.join(''), kind, lost: false };
  });

  // a lead-in ("The records are:") whose whole list is gone goes too, and then the substance went with it
  done.forEach((l, i) => {
    if (l.kind !== 'text' || l.lost || !/[:：]\s*$/.test(l.out)) return;
    let seen = false;
    let alive = false;
    for (let j = i + 1; j < done.length && (done[j]!.kind !== 'text' || done[j]!.lost); j++) {
      if (done[j]!.lost) seen = true;
      else if (done[j]!.kind !== 'blank') alive = true;
    }
    if (seen && !alive) {
      l.lost = true;
      damaged = true;
    }
  });
  const left = done.filter(l => !l.lost);
  // a list that starts in the middle, whoever cut it (the model was given the middle of a guide, or a step was dropped)
  const nums = left.filter(l => l.kind === 'num');
  if (nums.length) {
    const m = ITEM.exec(nums[0]!.out)!;
    if (Number(foldArabic(m[2]!).replace(/\D/g, '')) !== 1 || LEANS_HARD.test(m[4]!))
      damaged = true;
  }
  const out = left
    .map(l => l.out)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!out || LEANS_HARD.test(out)) damaged = true;
  return { text: out, damaged };
}

/**
 * The guide's own numbered steps, for when the model could not write them: the first list that starts at 1, with its sub-points. Null when the guide
 * has no such list or a line of it would not survive the rails (then the link to the guide is the answer).
 */
export function guideSteps(guide: string): string | null {
  const lines = guide.replace(/\n\n(?=\s*(?:\d+\.|-)\s)/g, '\n').split('\n');
  const at = lines.findIndex(l => /^1\.\s/.test(l));
  if (at < 0) return null;
  const out: string[] = [];
  for (const l of lines.slice(at)) {
    if (!/^(?:\d+\.|\s*-)\s/.test(l)) break;
    out.push(l);
  }
  // a list cut by the size of a piece is not a whole answer
  if (out.length < 2 || !ENDS.test(out[out.length - 1]!.replace(/[*_`]/g, ''))) return null;
  return out.join('\n').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
}
