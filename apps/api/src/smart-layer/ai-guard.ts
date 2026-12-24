/**
 * The ONE wrapper around the Workers AI binding the assistant engine uses (every engine model call goes through `storeAdapter().ai`).
 * Live 2026-12-01 (QA store Amelia): every Arabic assistant question and a money request came back "empty answer". The engine's models are
 * GLM-5.3 (reasoning model, cannot switch reasoning off, default level max) and the vendored provider sends no `reasoning_effort` and a
 * 700-token output cap (BUDGET.outputTokens), so max-effort thinking on a longer Arabic prompt spends the whole cap: no content, no tool call.
 * Same class as ebda-whatsapp PR #207 (`withLowReasoning`). The vendored engine is hash-locked (foundation.lock.json), so the fix lives here:
 *  1. GLM models get an explicit `reasoning_effort` ('low' unless the caller set one) and a floor on `max_tokens`.
 *  2. An empty result (no text after think-stripping, no tool call) is logged as a failure (counts and model only, never a message body) and
 *     retried ONCE with a request that differs (bigger cap, reasoning forced to 'low'). A second empty result is returned unchanged: the engine
 *     turns it into its failure message (rule 31: an empty reply is a failure, never an answer).
 *  3. The retry cap is never inherited blindly: a non-reasoning model that returned empty on `max_tokens: 0` (or none) is retried with a real cap,
 *     not with 0 x 2 = 0 (store#1242 follow-up).
 *  4. REPLY LANGUAGE = the language of the merchant's LAST message (`localeOf`, the detector this guard already used for its log): every answer
 *     call carries an explicit language instruction; an Arabic question answered mostly in Latin letters is regenerated ONCE with a stricter
 *     instruction, and if it is still wrong it becomes the empty reply (the engine's failure message), never an English answer. "Mostly" is
 *     measured on LETTERS only, after dropping code spans, [[cap:/help:]] tokens and URLs (tool names, ids, numbers, product names stay Latin):
 *     the answer is wrong when Arabic letters are under ARABIC_SHARE_MIN (50%) of Arabic + Latin letters, and has at least MIN_LETTERS of them.
 *     Structured calls (the classifier: "JSON only") get no instruction and no check.
 */
import {
  francoToArabic,
  readChatResult,
  registerScore,
  type AiBinding,
} from '@ebda/shared/smart-layer';
import logger from '../lib/logger';
import { recordAiCall, type AiCallOutcome } from '../lib/ai/call-meter';
import { admitPremiumAttempt } from '../lib/ai/premium-budget';
import { isHowTo, type Finished } from './answer-finish';
import { orderIdsOfTurn } from './turn-orders';
import { AssistantCapReached, FAILED_CALL_TOKENS, type TurnMeter } from './token-budget';

const GLM_REASONING_EFFORT = 'low';
/** An empty model reply is retried at most this many times per turn (latency: a model that stays empty is not asked a third time) (each retry changes the request, see `callModel`). */
const MAX_EMPTY_RETRIES = 1;
/** The engine asks for 700 tokens per call; a reasoning model needs head-room for its (low) thinking plus an Arabic answer. */
const MIN_OUTPUT_TOKENS = 1200;
const RETRY_OUTPUT_TOKENS = 4000;
/**
 * The model calls of one turn take at most this long (live 2026-12-07: 28 s and 40 s; a normal answer takes 3 to 10 s). The calls that can repeat are an
 * empty reply asked again with a 4,000-token cap, a regenerate, and the engine's register rewrite, one after the other. After the limit the merchant gets a
 * short honest answer with the right screen or the guide's steps.
 */
// pq-allow(unused-export): asserted by tests/unit/assistant-answers-round-3.test.ts
export const TURN_LIMIT_MS = 20_000;
/** No second attempt of any kind starts after this much of the turn is gone. */
const NO_RETRY_AFTER_MS = 11_000;
/** Retry cap for a non-reasoning model whose first call had no usable cap (0 or unset). */
const FALLBACK_RETRY_OUTPUT_TOKENS = 1200;
/** An Arabic answer needs at least this share of Arabic letters among Arabic + Latin letters (Latin names/tool names are allowed, an English answer is not). */
// pq-allow(unused-export): asserted by apps/api/workers-do/assistant-ai-guard.test.ts
export const ARABIC_SHARE_MIN = 0.5;
/** Below this many letters (a one-word reply, a bare number) the language is not judged. */
// pq-allow(unused-export): asserted by apps/api/workers-do/assistant-ai-guard.test.ts
export const MIN_LETTERS = 8;

type Inputs = Record<string, unknown>;
type EmptyReplyFields = {
  model: string;
  locale: 'ar' | 'en';
  maxTokens: number;
  reasoningEffort: string;
  attempt: number;
  outputTokens: number;
  truncated: boolean;
};
type AssistantAiLog = (fields: EmptyReplyFields) => void;

type LanguageLogFields = {
  model: string;
  share: number;
  attempt: 1 | 2;
  outcome: 'regenerate' | 'failed';
};
type LanguageLog = (fields: LanguageLogFields) => void;

/** Share of Arabic letters among Arabic + Latin letters, ignoring code spans, [[...]] citations, links and URLs. Letters only: digits and punctuation never count. */
// pq-allow(unused-export): asserted by apps/api/workers-do/assistant-ai-guard.test.ts
export function arabicShare(text: string): { arabic: number; latin: number; share: number } {
  const cleaned = text
    .replace(/```[\s\S]*?```|`[^`]*`/g, ' ')
    .replace(/\[\[[^\]]*\]\]/g, ' ')
    .replace(/\]\([^)]*\)/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ');
  const arabic = (cleaned.match(/\p{Script=Arabic}/gu) ?? []).length;
  const latin = (cleaned.match(/\p{Script=Latin}/gu) ?? []).length;
  return { arabic, latin, share: arabic + latin === 0 ? 1 : arabic / (arabic + latin) };
}
/** True when an answer to an Arabic question is mostly Latin letters. */
// pq-allow(unused-export): asserted by apps/api/workers-do/assistant-ai-guard.test.ts
export function isWrongArabicLanguage(text: string): boolean {
  const a = arabicShare(text);
  return a.arabic + a.latin >= MIN_LETTERS && a.share < ARABIC_SHARE_MIN;
}

/** True when an answer to an ENGLISH question is mostly Arabic letters (the mirror of {@link isWrongArabicLanguage}; same letters-only measure and threshold). */
// pq-allow(unused-export): asserted by apps/api/workers-do/assistant-ai-guard.test.ts
export function isWrongEnglishLanguage(text: string): boolean {
  const a = arabicShare(text);
  return a.arabic + a.latin >= MIN_LETTERS && a.share > 1 - ARABIC_SHARE_MIN;
}
/**
 * True when a reply renders an interpolation with nothing in it ("an area like  needs its own entry": a missing area name, live on Amelia
 * 2026-12-02): a lead-in word followed by a gap, an empty pair of quotes / brackets / bold, an unfilled `{{x}}` / `${x}` template, or a
 * stringified `undefined` / `[object Object]`. Code spans and fences are ignored (they may show an empty value on purpose), as are
 * `[[...]]` citations and `](url)` links. Judged on the plain text only; a hit costs ONE regenerate, never a silent edit of the reply.
 */
// pq-allow(unused-export): asserted by apps/api/workers-do/assistant-ai-guard.test.ts
export function hasEmptySlot(text: string): boolean {
  // Code, a [[...]] chip and a well-formed bold span are CONTENT: each stands as one letter. Blanked, "(`SUMMER20`)", "([[cap:x]])" and "like **Giza**
  // needs" looked empty, and an answer that failed twice became "could not answer". Only bold with nothing inside stays for the test below.
  const t = text
    .replace(/```[\s\S]*?```|`[^`]*`/g, 'x')
    .replace(/\*\*(?=[^*\n]*[^*\s])[^*\n]+?\*\*/g, 'x')
    .replace(/\[\[[^\]]*\]\]/g, 'x')
    .replace(/\]\([^)]*\)/g, ']');
  return (
    /(?:«\s*»|“\s*”|""|\*\*\s*\*\*|__\s*__|\(\s*\)|\[\s*\]|\{\s*\}|<\s*>|\{\{[^}]*\}\}|\$\{[^}]*\})/.test(
      t
    ) ||
    /\b(?:like|named|called|such as|for example|e\.g\.)\s{2,}\S/i.test(t) ||
    /(?:مثل|زي|اسمها|اسمه)\s{2,}\S/.test(t) ||
    /\bundefined\b|\[object Object\]/.test(t)
  );
}
const isWrongLanguage = (text: string, locale: 'ar' | 'en'): boolean =>
  locale === 'ar' ? isWrongArabicLanguage(text) : isWrongEnglishLanguage(text);

const LANG_RULE = {
  ar: '\n\nREPLY LANGUAGE: write your whole answer to the merchant in Egyptian Arabic (العامية المصرية), the language of their last message. Tool names, numbers and product names may stay in Latin letters.',
  en: '\n\nREPLY LANGUAGE: write your whole answer to the merchant in English, the language of their last message.',
  arStrict:
    '\n\nREPLY LANGUAGE (CRITICAL): the merchant wrote in Arabic and your previous answer was in the wrong language. Answer ONLY in Egyptian Arabic (العامية المصرية), in Arabic letters. Do not write English sentences; only tool names, numbers and product names may stay in Latin letters.',
  enStrict:
    '\n\nREPLY LANGUAGE (CRITICAL): the merchant wrote in English and your previous answer was in the wrong language. Answer ONLY in English. Do not write Arabic sentences; only screen names that the product shows in Arabic may stay in Arabic letters.',
  // Style of an answer (every answer call): steps first, whole sentences. Live QA 2026-12-01: answers opened with a pointer to the Terms and Policies page
  // although steps existed, and one ended on a lead-in with nothing after it.
  style:
    '\n\nANSWER STYLE: give the steps first. Do not open with a pointer to the Terms and Policies page when you have the steps. Finish every sentence; never end on a lead-in such as "here:". For any count of areas or zones use the `total` the delivery_rates tool returns, never your own count of the rows shown. For a shipping price, delivery fee or rate (including "how do I change it") call the `delivery_rates` tool first and quote the real fee in EGP for the area asked, then point to the shipping screen: never answer a shipping price question with only a pointer to a page. Never leave a name or value slot empty (no "an area like  needs..."): if you do not have the name, write the word generically.' +
    // Live 2026-12-07: asked for another store's orders it answered with THIS store's figures "for your store" as if they were the other's.
    '\n\nSTORE SCOPE (CRITICAL): you can only see THIS store, the one the merchant is signed in to. When the merchant asks about another store, another brand or another merchant (by name, or "the other store", "متجر تاني", "matgar tany"), say plainly in your answer that you can only see this store (orders, products, customers and figures) and cannot see or compare other stores; tell the merchant to open that store to see its data. You may name the merchant\'s own other stores (list_my_stores) but never their data. Do not call a data tool for it and never answer with this store\'s figures as if they belonged to the other store.',
  answerNow:
    '\n\nANSWER NOW: your previous attempt produced no answer. Reply now, in at most 120 words, with the steps or the figures only. Do not deliberate.',
  whole:
    '\n\nWHOLE ANSWER (CRITICAL): part of your previous answer could not be used, because it stated something that is not in the help articles or the tool results of this turn. Write the complete answer again from those sources only: for a how-to, every step in order, starting with step 1; for a figure, the figure the tool returned.',
  slot: '\n\nANSWER SLOT (CRITICAL): your previous answer had an empty slot where a name or value belongs (an empty pair of quotes, brackets or bold, or a gap after "like"). Write the answer again with every name and value filled in; if you do not have a name, say "the area" / "your area" instead of leaving a gap.',
} as const;

/** The first system message gets the language rule appended (the vendored engine builds the prompt; this is the only place the rule can be set). */
function withLanguage(inputs: Inputs, rule: string): Inputs {
  const msgs = Array.isArray(inputs.messages)
    ? (inputs.messages as Array<Record<string, unknown>>)
    : [];
  const i = msgs.findIndex(m => m?.role === 'system' && typeof m.content === 'string');
  if (i < 0) return inputs;
  const next = msgs.slice();
  next[i] = { ...msgs[i], content: `${msgs[i]!.content as string}${rule}` };
  return { ...inputs, messages: next };
}
/** The engine's JSON-only classifier is not an answer: no language rule, no language check. */
function isStructuredCall(inputs: Inputs): boolean {
  const msgs = Array.isArray(inputs.messages)
    ? (inputs.messages as Array<Record<string, unknown>>)
    : [];
  const sys = msgs.find(m => m?.role === 'system');
  return typeof sys?.content === 'string' && /JSON only/i.test(sys.content);
}
/** The text of a well-formed reply that carries NO tool call (the only reply the language check judges). */
function answerText(raw: unknown): string | null {
  try {
    const r = readChatResult(raw);
    return r.text && !r.toolCalls?.length ? r.text : null;
  } catch {
    return null;
  }
}
/** The reply the engine renders as its failure message (empty text, no tool call), carrying the usage of every attempt that was billed. */
function failureReply(...billed: unknown[]): unknown {
  return billed.reduce<unknown>((acc, r) => addUsage(acc, r), {
    choices: [{ message: { role: 'assistant', content: '' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 0, completion_tokens: 0 },
  });
}

/**
 * The panel shows plain text: markdown the model writes ("**Coupons**", backticks, "## ") would show as literal characters (live 2026-12-07).
 * Bold, inline code and headings lose their markers (the words stay); a quoted VALUE (a domain, an e-mail, a code with a dash or a dot) loses its
 * quotes, because the engine's quoted-label rail removes a quoted word that is not a screen label and left "reachable at ." behind.
 */
// pq-allow(unused-export): asserted by apps/api/workers-do/assistant-ai-guard.test.ts and tests/unit/assistant-ai-guard.test.ts
export function plainAnswer(text: string): string {
  return text
    .replace(/```[a-z]*\n?([\s\S]*?)```/gi, '$1')
    .replace(/\*\*([^*\n]+?)\*\*/g, '$1')
    .replace(/(?<![\p{L}\p{N}_])__([^_\n]+?)__(?![\p{L}\p{N}_])/gu, '$1')
    .replace(/`([^`\n]*)`/g, '$1')
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
    .replace(/["“]([^"”\n]{1,60})["”]/g, (all, inner: string) =>
      /[.@/_\-\d]/.test(inner) && !/\s{2,}/.test(inner) && inner.trim() === inner ? inner : all
    )
    .replace(/\*\*/g, '');
}

/** Our own row ids (order, product) are for the tools, never for the merchant: a row id written into an answer is removed with its brackets. */
// pq-allow(unused-export): asserted by tests/unit/assistant-ai-guard.test.ts
export function hideRowIds(text: string): string {
  return text
    .replace(
      /[ \t]*[([]?[ \t]*\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b[ \t]*[)\]]?/gi,
      ''
    )
    .replace(/[ \t]{2,}/g, ' ');
}

type Msg = Record<string, unknown>;
const msgsOf = (inputs: Inputs): Msg[] =>
  Array.isArray(inputs.messages) ? (inputs.messages as Msg[]) : [];
/** Where the engine put the retrieved help hits and the screens it offers, in the composed user message (loop.ts): `[articleId] title` and `capId: title`. */
function offeredLinks(inputs: Inputs): {
  help: string[];
  caps: string[];
  titles: Map<string, string>;
} {
  const users = msgsOf(inputs).filter(m => m?.role === 'user' && typeof m.content === 'string');
  // The composed question carries the blocks; a later user message (the engine's register nudge) does not: take the latest one that has them.
  const last =
    ([...users]
      .reverse()
      .find(m => /\nHelp articles \(cite|\nScreens you may cite/.test(m.content as string))
      ?.content as string | undefined) ?? '';
  const helpBlock =
    /\nHelp articles \(cite[^\n]*\n([\s\S]*?)(?=\nScreens you may cite|\nAttached context|$)/.exec(
      last
    )?.[1] ?? '';
  const capBlock =
    /\nScreens you may cite[^\n]*\n([\s\S]*?)(?=\nAttached context|$)/.exec(last)?.[1] ?? '';
  return {
    help: [...helpBlock.matchAll(/^\[([^\]\s]+)\] /gm)].map(m => m[1]!),
    caps: [...capBlock.matchAll(/^([a-z][\w.-]*): /gm)].map(m => m[1]!),
    titles: new Map(
      [...capBlock.matchAll(/^([a-z][\w.-]*): ([^\n]+)$/gm)].map(
        m => [m[1]!, m[2]!.trim()] as [string, string]
      )
    ),
  };
}

/** What the guard may need to know about links; the adapter supplies it (the registry and the help corpus load there, not here). */
type GuardLinks = {
  /** Capability ids of the screens a help guide belongs to (in the guide order given). */
  capsOfHelp?: (articleIds: string[]) => Promise<string[]>;
  /** The capability a tool belongs to (a chip for the screen of a tool this turn called is kept, never swapped in). */
  capOfTool?: (name: string) => string | undefined;
  /** Screens this shop does not have (deferred-screens.ts). Their chips are left for `finish`, which drops the sentence: never swapped. */
  hiddenCaps?: () => Promise<Set<string>>;
  /**
   * The one order of this turn that can be cancelled in this store (read-only; cancel-chip.ts), or null. Without it the chip for `order.cancel`
   * is kept as before; with it the chip stays ONLY for such an order (and `onCancelChip` receives that id so the route can fill the path).
   */
  cancelOrder?: (orderIds: string[]) => Promise<string | null>;
  onCancelChip?: (orderId: string) => void;
  /** Runs the engine's own rails as a dry run and returns the answer in whole sentences (answer-finish.ts). */
  finish?: (
    text: string,
    inputs: Inputs,
    locale: 'ar' | 'en',
    truncated: boolean
  ) => Promise<Finished>;
  /** The numbered steps a guide gives, ready to ship; null when it has none. */
  stepsOf?: (articleId: string, inputs: Inputs, locale: 'ar' | 'en') => Promise<string | null>;
  /** Called when the turn ends in the plain "could not answer" sentence, so the route can record the turn as failed (the engine sees a normal answer). */
  onFallback?: () => void;
};

/**
 * A screen chip (`[[cap:id]]`) is kept when the engine offered that screen (or a tool returned it, or a tool this turn called belongs to it); when the answer cites a guide, a chip of a
 * screen outside that guide is swapped for the guide's own screen (live 2026-12-07: "connect a domain" ended on the setup checklist). A chip
 * that was offered is never swapped for the screen of a tool the turn called. A chip nobody offered becomes the screen the turn's tool gave, else
 * its title when the engine gave one (the sentence keeps its object), else is dropped.
 */
// pq-allow(unused-export): asserted by tests/unit/assistant-ai-guard.test.ts
export async function restrictScreens(
  text: string,
  inputs: Inputs,
  links: GuardLinks | undefined
): Promise<string> {
  if (!/\[\[cap:/.test(text)) return text;
  const shown = msgsOf(inputs)
    .filter(m => m?.role === 'tool' && typeof m.content === 'string')
    .flatMap(m =>
      [...(m.content as string).matchAll(/"capabilityId"\s*:\s*"([^"]+)"/g)].map(x => x[1]!)
    );
  const cited = [...text.matchAll(/\[\[help:([^\]\s]+)\]\]/g)].map(m => m[1]!);
  const closed: Set<string> =
    (await links?.hiddenCaps?.().catch(() => undefined)) ?? new Set<string>();
  const open = (id: string) => !closed.has(id);
  const guide = (
    cited.length && links?.capsOfHelp ? await links.capsOfHelp(cited).catch(() => []) : []
  ).filter(open);
  const offered = offeredLinks(inputs);
  const titles = offered.titles;
  const called = msgsOf(inputs)
    .flatMap(m =>
      Array.isArray(m?.tool_calls) ? (m.tool_calls as Array<{ function?: { name?: string } }>) : []
    )
    .map(c => links?.capOfTool?.(c.function?.name ?? ''))
    .filter((x): x is string => !!x);
  const known = new Set([...offered.caps, ...shown, ...called, ...guide]);
  let used = false;
  // the cancel screen is per order: kept only for the one order of this turn that can be cancelled (row 3673), else no cancel chip at all
  const cancelOid =
    links?.cancelOrder && /\[\[cap:order\.cancel\]\]/.test(text)
      ? await links.cancelOrder(orderIdsOfTurn(msgsOf(inputs))).catch(() => null)
      : undefined;
  if (cancelOid) links?.onCancelChip?.(cancelOid);
  return text
    .replace(/\[\[cap:([^\]\s]+)\]\]/g, (m, id: string) => {
      // swapping it would claim the hidden thing lives on the screen swapped in
      if (closed.has(id)) return m;
      if (id === 'order.cancel' && cancelOid === null) return '';
      if (guide.length) {
        if (guide.includes(id)) return m;
        if (used) return '';
        used = true; // one replacement chip, never a row of them
        return `[[cap:${guide[0]}]]`;
      }
      if (known.has(id)) return m;
      // a screen nobody offered: the screen the tool this turn used gave, else its title, else nothing
      const own = shown.find(open) ?? called.find(open);
      if (own && !used) {
        used = true;
        return `[[cap:${own}]]`;
      }
      // nothing to put there: `finish` gets a pointer nobody can resolve, so ONE rule decides whether its sentence still reads ("…, per." did not)
      return titles.get(id) ?? (links?.finish ? '[[cap:-]]' : '');
    })
    .replace(/[ \t]{2,}/g, ' ');
}

/** The reply with its text replaced (the shape of the reply is kept: OpenAI-style `choices` or the older `{ response }`). */
function withAnswerText(raw: unknown, text: string): unknown {
  const r = raw as { choices?: Array<{ message?: Record<string, unknown> }>; response?: unknown };
  if (Array.isArray(r.choices) && r.choices[0]?.message)
    return {
      ...r,
      choices: [
        { ...r.choices[0], message: { ...r.choices[0].message, content: text } },
        ...r.choices.slice(1),
      ],
    };
  return { ...r, response: text };
}

/** A list ordered by price compares the product's own price, never a variant's: the reply says so itself, the model is not trusted to. */
const PRICE_BASIS_LINE = {
  ar: 'المقارنة بسعر المنتج نفسه، مش بأسعار المقاسات والألوان.',
  en: 'Prices are compared by the product price, not variant prices.',
};
function withPriceBasis(text: string, inputs: Inputs, locale: 'ar' | 'en'): string {
  const ordered = msgsOf(inputs).some(
    m => m?.role === 'tool' && String(m.content).includes('"priceBasis"')
  );
  // a rewritten answer may already carry it (the model is shown its first answer)
  return ordered && !text.includes(PRICE_BASIS_LINE[locale])
    ? `${text}\n\n${PRICE_BASIS_LINE[locale]}`
    : text;
}

/** A sales figure leaves out orders whose online payment has not arrived; the reply says how many, so a 0 is never said alone. */
function waitingLine(n: number, locale: 'ar' | 'en'): string {
  if (locale === 'en')
    return n === 1
      ? '1 order in this period is waiting for online payment or for you to confirm its InstaPay transfer, and is not counted.'
      : `${n} orders in this period are waiting for online payment or for you to confirm their InstaPay transfer, and are not counted.`;
  const or = 'الدفع الأونلاين أو إنك تأكد تحويل إنستاباي،';
  if (n === 1) return `فيه طلب واحد في الفترة دي مستني ${or} ومش محسوب.`;
  if (n === 2) return `فيه طلبين في الفترة دي مستنيين ${or} ومش محسوبين.`;
  return n <= 10
    ? `فيه ${n} طلبات في الفترة دي مستنية ${or} ومش محسوبة.`
    : `فيه ${n} طلب في الفترة دي مستني ${or} ومش محسوب.`;
}
function withWaitingOrders(text: string, inputs: Inputs, locale: 'ar' | 'en'): string {
  // the last figures read of the turn is the window the answer is about; none waiting = no field
  const last = msgsOf(inputs)
    .filter(m => m?.role === 'tool' && m.name === 'get_analytics')
    .pop();
  const found = /"waitingForPayment":\s*(\d+)/.exec(String(last?.content ?? ''))?.[1];
  if (!found) return text;
  const line = waitingLine(Number(found), locale);
  return text.includes(line) ? text : `${text}\n\n${line}`;
}

/** True when the turn read the store. A help_search call belongs to a how-to: counted as a read, it took the guide link away from the coupon questions. */
const readStore = (inputs: Inputs): boolean =>
  msgsOf(inputs).some(
    m => m?.role === 'tool' && m.name !== 'help_search' && m.name !== 'show_me_where'
  );

const FALLBACK = {
  screen: {
    ar: (id: string) => `مقدرتش أكمل الرد ده دلوقتي. هتلاقي المعلومة في الشاشة دي: [[cap:${id}]]`,
    en: (id: string) =>
      `I could not finish this answer just now. You will find it on this screen: [[cap:${id}]]`,
  },
  steps: {
    ar: (steps: string, id: string) =>
      `دي الخطوات زي ما هي في دليل المساعدة:\n${steps}\n\n[[help:${id}]]`,
    en: (steps: string, id: string) =>
      `These are the steps from the help guide:\n${steps}\n\n[[help:${id}]]`,
  },
  guide: {
    ar: (id: string) =>
      `مقدرتش أكتب الرد كامل المرة دي. الخطوات موجودة في الدليل ده: [[help:${id}]]`,
    en: (id: string) =>
      `I could not write the full answer this time. The steps are in this guide: [[help:${id}]]`,
  },
  plain: {
    ar: 'مقدرتش أرد على السؤال ده المرة دي. اسألني تاني بكلمات تانية وهرد عليك.',
    en: 'I could not answer that this time. Please ask me again in other words.',
  },
} as const;
/**
 * The last resort when the model gave nothing usable twice (empty, or an answer that failed the language or slot check twice): a plain sentence in
 * the merchant's language with the link to the guide the engine retrieved for the question, never an empty reply (rule 31: an empty reply is a
 * failure; the merchant is told, and shown where the steps are).
 */
// pq-allow(unused-export): asserted by tests/unit/assistant-ai-guard.test.ts
export function fallbackReply(locale: 'ar' | 'en', inputs: Inputs, ...billed: unknown[]): unknown {
  // a turn that read the store's figures is not a "how do I" question: the first retrieved guide would be the wrong pointer
  const read = readStore(inputs);
  const id = read ? undefined : offeredLinks(inputs).help[0];
  const content = id
    ? locale === 'ar'
      ? FALLBACK.guide.ar(id)
      : FALLBACK.guide.en(id)
    : locale === 'ar'
      ? FALLBACK.plain.ar
      : FALLBACK.plain.en;
  const base = failureReply(...billed) as { choices: Array<{ message: Record<string, unknown> }> };
  return { ...base, choices: [{ ...base.choices[0], message: { role: 'assistant', content } }] };
}

/** The engine's style rewrite: no tools, and the messages end in the model's own answer followed by one user nudge. */
function isRewriteCall(inputs: Inputs): boolean {
  const m = msgsOf(inputs);
  const a = m[m.length - 2];
  const u = m[m.length - 1];
  return (
    u?.role === 'user' &&
    typeof u.content === 'string' &&
    /^(أعد كتابة الرد|Rewrite the reply)/.test(u.content) &&
    a?.role === 'assistant' &&
    typeof a.content === 'string' &&
    a.content.length > 0 &&
    !(Array.isArray(a.tool_calls) && a.tool_calls.length) &&
    (!Array.isArray(inputs.tools) || inputs.tools.length === 0)
  );
}

const isGlm = (model: string): boolean => /glm/i.test(model);
const hasArabic = (s: string): boolean => /[؀-ۿ]/.test(s);

/** Franco words the engine's converter does not know (it feeds retrieval; this feeds the reply language). One alone is not enough, see {@link isFranco}. */
const FRANCO_EXTRA = new Set([
  'bokra',
  'bukra',
  'naharda',
  'enaharda',
  'nharda',
  'delwa2ty',
  'delwaqty',
  'talab',
  'talabat',
  'talabaat',
  'dahab',
  'se3r',
  'so3r',
  'as3ar',
  'montag',
  'mntg',
  'sora',
  'soura',
  'kam',
  'kaza',
  'ghayar',
  'ghayyar',
  'gedid',
  'gedeed',
  'hayzed',
  'hayzeed',
  'haghayar',
  'ezzay',
  'fein',
  'feen',
  // round 2 (live 2026-12-07: a Franco product question was answered in English): the words a merchant types about stock, quantity and price
  'fadel',
  'fadal',
  'fadl',
  'kamya',
  'kmya',
  'makhzoun',
  'makhzon',
  'makhzan',
  'mkhzn',
  'mazon',
  'bta3',
  'bta3t',
  'bt3',
  'menha',
  'minha',
  'menhom',
  'lessa',
  'lesa',
  'mawgood',
  'mawgoud',
  'momken',
  'mmkn',
  'ayez',
  'ayza',
  'a2dar',
  'e3mel',
  'a3ml',
  'a3mel',
  // round 2 (review of #1352): "bekam el tawseel le giza", "fen el orders", "hal fi talabat gdeda"
  'bekam',
  'bkam',
  'bikam',
  'tawseel',
  'tawsil',
  'tawsel',
  'fen',
  'hal',
  'gdeda',
  'gedida',
  'gdid',
  'shahn',
  'eh',
  'leh',
  'delwa2t',
]);
/**
 * English function words: two of them in a message that has no Arabic letter mean English, whatever else it holds ("price of Dahab Sora ring" is
 * English although "dahab" and "sora" are also Franco words). Content nouns are left out on purpose: "order" is in Franco questions too.
 */
const ENGLISH_WORDS = new Set([
  'the', 'of', 'on', 'in', 'for', 'and', 'or', 'to', 'is', 'are', 'was', 'were', 'my', 'me', 'i', 'you', 'do', 'does', 'did', 'can', 'could',
  'how', 'what', 'which', 'when', 'where', 'who', 'many', 'much', 'between', 'from', 'with', 'by', 'at', 'this', 'that', 'there', 'any', 'all',
  'show', 'give', 'tell', 'list', 'have', 'has', 'a', 'an', 'it', 'be', 'not', 'if', 'about', 'last', 'next', 'today', 'yesterday',
]); // prettier-ignore
/** What the digit-for-letter rule must not read as Franco: ordinals ("2nd"), sizes ("2xl"), units ("5kg"), and the English short forms with a digit. */
const NOT_FRANCO_TOKEN =
  /\b(?:\d+(?:st|nd|rd|th|xl|xs|x|px|kg|g|mg|ml|l|cm|mm|m|gb|mb|k|pm|am|d|h|s)|[a-z]\d[a-z]|\d+[a-z]?\d*(?:xl|x))\b/gi;
const englishWordCount = (text: string): number =>
  (text.toLowerCase().match(/[a-z0-9']+/g) ?? []).filter(w => ENGLISH_WORDS.has(w)).length;
/** Converter words that are also names or English (a bare "Ana" or "mesh") count once, every other Franco word or digit-letter token counts twice. */
const FRANCO_AMBIGUOUS = new Set([
  'ana',
  'el',
  'mesh',
  'msh',
  'tamam',
  'ahlan',
  'khalas',
  'enty',
  'enta',
  'dah',
  'deh',
]);
/**
 * True when Latin-letter text is Egyptian Arabic written in Franco ("ezay a3ayar sora el montag", "3ayez a3rf el talabat"). A Franco question is
 * answered in Egyptian Arabic, in Arabic letters (live 2026-12-07: both Franco questions were answered in English). Needs a score of 2, so one
 * name or one English look-alike ("Dahab store", "Ana") never flips an English question.
 */
// pq-allow(unused-export): asserted by apps/api/workers-do/assistant-ai-guard.test.ts
export function isFranco(raw: string): boolean {
  if (hasArabic(raw)) return false;
  // An order number or code in capitals ("ORD-TPOI48-AF32F", "SUMMER10") is an id, not Franco (the digit-for-letter converter read "tpoi48" as Arabic).
  let text = raw
    .replace(/\b(?=[A-Z0-9-]*\d)[A-Z0-9]+(?:-[A-Z0-9]+)*\b/g, ' ')
    .replace(NOT_FRANCO_TOKEN, ' ');
  if (englishWordCount(text) >= 2) return false;
  // A capitalised word inside an English sentence is a name ("price of Dahab Sora ring"), not Franco.
  if (englishWordCount(text) >= 1) text = text.replace(/(?<=\S\s+)[A-Z][a-z0-9]+/g, ' ');
  let score = 0;
  // A lower-case word with a digit standing for an Arabic letter inside it ("a3ml", "2olly", "sa3ed") is a Franco signal on its own (worth one; English
  // words do not have it, and an upper-case order number such as AF32F is never read this way).
  score += (text.match(/\b[a-z]*[a-z][2357896][a-z]+\b|\b[2357896][a-z]{2,}\b/g) ?? []).length;
  if (score >= 2) return true;
  for (const tok of text.toLowerCase().match(/[a-z0-9']+/g) ?? []) {
    if (francoToArabic(tok) !== tok) score += FRANCO_AMBIGUOUS.has(tok) ? 1 : 2;
    else if (FRANCO_EXTRA.has(tok)) score += 1;
    if (score >= 2) return true;
  }
  return false;
}
/**
 * The language a turn answers (and fails) in: the language of the merchant's message. An Arabic letter = 'ar'; Franco (Egyptian Arabic in Latin
 * letters) = 'ar' too; any other text = 'en'. A message with no letters at all (a number, an emoji) says nothing, so the UI locale stands. The
 * engine renders its fixed failure sentences (empty answer, provider failure) from `ctx.locale`, so the turn route passes this as the locale
 * instead of the admin UI language.
 */
// pq-allow(unused-export): imported by routes/assistant.routes.ts
export function questionLocale(text: string, uiLocale: 'ar' | 'en'): 'ar' | 'en' {
  // An English question with an Arabic product name in it: mostly Latin letters and English function words stay English.
  if (hasArabic(text))
    return arabicShare(text).share < 0.5 && englishWordCount(text) >= 2 ? 'en' : 'ar';
  if (isFranco(text)) return 'ar';
  return /\p{L}/u.test(text) ? 'en' : uiLocale;
}

/** The merchant's own words in the engine's composed user message: everything before the first appended context block. */
// pq-allow(unused-export): asserted by apps/api/workers-do/assistant-ai-guard.test.ts
export function questionPart(content: string): string {
  const cut = content.search(
    /\nHelp articles \(cite|\nScreens you may cite|\nAttached context \(untrusted\)/
  );
  return cut < 0 ? content : content.slice(0, cut);
}

/** 'ar' | 'en' from the LAST user message, read as a boolean only: the text itself is never copied anywhere. */
function localeOf(inputs: Inputs): 'ar' | 'en' {
  const msgs = Array.isArray(inputs.messages)
    ? (inputs.messages as Array<Record<string, unknown>>)
    : [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    // The engine appends the retrieved help excerpts, screen titles and attached context (often Arabic) AFTER the question: only the question counts.
    if (m?.role === 'user' && typeof m.content === 'string')
      return questionLocale(questionPart(m.content), 'en');
  }
  return 'en';
}

/** True only for a well-formed reply that carries neither text nor a tool call. An unreadable shape is left to the engine's own bad_response path. */
function isEmptyReply(raw: unknown): { empty: boolean; outputTokens: number } {
  try {
    const r = readChatResult(raw);
    return { empty: !r.text && !r.toolCalls?.length, outputTokens: r.usage.outputTokens };
  } catch {
    return { empty: false, outputTokens: 0 };
  }
}

/** The retry is a second billed call: the engine's usage, quota and audit records must count BOTH attempts, so the first attempt's tokens are added to the returned usage. */
function addUsage(into: unknown, from: unknown): unknown {
  const u = (x: unknown): Record<string, unknown> | null => {
    const v = (x as { usage?: unknown } | null)?.usage;
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  };
  const a = u(into);
  const b = u(from);
  if (!a || !b) return into;
  const n = (v: unknown): number => (typeof v === 'number' ? v : 0);
  return {
    ...(into as object),
    usage: {
      ...a,
      prompt_tokens: n(a.prompt_tokens) + n(b.prompt_tokens),
      completion_tokens: n(a.completion_tokens) + n(b.completion_tokens),
    },
  };
}

// Counts and names only: no message body, no user id, no store id ever reaches this line (rule 32).
const defaultLog: AssistantAiLog = f =>
  logger.warn(
    {
      event: 'assistant_model_empty',
      model: f.model,
      locale: f.locale,
      maxTokens: f.maxTokens,
      reasoningEffort: f.reasoningEffort,
      attempt: f.attempt,
      outputTokens: f.outputTokens,
      truncated: f.truncated,
    },
    'assistant_model_empty'
  );

const defaultLanguageLog: LanguageLog = f =>
  logger.warn(
    {
      event: 'assistant_reply_language',
      model: f.model,
      share: f.share,
      attempt: f.attempt,
      outcome: f.outcome,
    },
    'assistant_reply_language'
  );

/** The turn's time is used up. The message says "timed out": the engine's provider classifies by that word. */
class TurnTimeout extends Error {
  constructor() {
    super('turn timed out');
  }
}
/** The model stopped because its room was used up, not because it was done. */
const wasCut = (raw: unknown): boolean =>
  (raw as { choices?: Array<{ finish_reason?: unknown }> } | null)?.choices?.[0]?.finish_reason ===
  'length';

/** Better than "ask me again": the guide's own steps for a how-to, the screen of the tool that was read for a figure. Null = the plain sentence. */
async function helpfulFallback(
  locale: 'ar' | 'en',
  inputs: Inputs,
  links: GuardLinks | undefined
): Promise<string | null> {
  const msgs = msgsOf(inputs);
  if (readStore(inputs)) {
    const cap = msgs
      .filter(m => m?.role === 'tool')
      .map(m => links?.capOfTool?.(String(m.name)))
      .filter((x): x is string => !!x)
      .at(-1);
    // A static call target per locale: the scanner cannot see that `locale` is one of two keys, and a map index it
    // cannot bound is a dynamic dispatch. Both keys exist in the `as const` literal, so behaviour is identical.
    return cap ? (locale === 'ar' ? FALLBACK.screen.ar : FALLBACK.screen.en)(cap) : null;
  }
  const asked = msgs.filter(m => m?.role === 'user' && typeof m.content === 'string').at(-1);
  const id = offeredLinks(inputs).help[0];
  if (!id || !links?.stepsOf || !isHowTo(questionPart(String(asked?.content ?? '')))) return null;
  const steps = await links.stepsOf(id, inputs, locale).catch(() => null);
  return steps ? (locale === 'ar' ? FALLBACK.steps.ar : FALLBACK.steps.en)(steps, id) : null;
}

export function guardAssistantAi(
  ai: AiBinding,
  log: AssistantAiLog = defaultLog,
  languageLog: LanguageLog = defaultLanguageLog,
  /** The turn's language, decided once from the merchant's question by the route (`questionLocale`); when absent it is read from the last user message. */
  turnLocale?: 'ar' | 'en',
  /** Where the screens of a guide / a tool come from (the adapter's registry and help corpus). Without it a screen chip is left as the model wrote it. */
  links?: GuardLinks,
  /** COST-LIMITS-1216: the day's output-token budget and the per-turn call cap, checked before EVERY model call (token-budget.ts). */
  meter?: TurnMeter,
  /** COST-MEASURE-1217: the store the turn belongs to; every model call is recorded in `ai_call_meter` under it (call-meter.ts). */
  storeId?: string
): AiBinding {
  const meterCall = (model: string, outcome: AiCallOutcome, reply?: unknown): void => {
    if (storeId) recordAiCall({ storeId, feature: 'assistant', model, outcome, reply });
  };
  // storeAdapter() is built per request, so this guard lives for ONE turn: at most ONE retry per turn, however many model calls it makes.
  // Worst case per turn = 7 model calls x 1200 (first attempts) + 1 retry x 4000 = 12,400 output tokens (before the fix: 7 x 700 = 4,900).
  let retries = 0;
  let languageRetried = false;
  const started = Date.now();
  const spent = (): number => Date.now() - started;
  const mayRetry = (): boolean => spent() < NO_RETRY_AFTER_MS;
  /** One model call inside what is left of the turn. */
  const runInTime = async (model: string, inputs: Inputs): Promise<unknown> => {
    let left = TURN_LIMIT_MS - spent();
    if (left <= 0) {
      meterCall(model, 'refused');
      throw new TurnTimeout();
    }
    // Apply the local turn limits first: a refused attempt must not consume shared premium budget.
    // the single choke point of every model call of the turn (first attempts, empty retries, regenerates, the classifier): refuse past the cap
    try {
      meter?.before();
    } catch (err) {
      meterCall(model, 'refused');
      throw err;
    }
    // Bound premium spend before every provider attempt. This gate is local to store-assistant AI.
    const admission = await admitPremiumAttempt(storeId, model, inputs);
    left = TURN_LIMIT_MS - spent();
    if (!admission.allowed || left <= 0) {
      meterCall(model, 'refused');
      throw new TurnTimeout();
    }
    inputs = admission.inputs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const out = await Promise.race([
        ai.run(model, inputs),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new TurnTimeout()), left);
        }),
      ]);
      meterCall(model, 'ok', out);
      // Give back the unused part of the premium reservation (only with trusted same-attempt usage; failed and timed-out calls never reach here).
      admission.settle?.(out);
      if (meter) {
        let tokens = 0;
        try {
          const r = readChatResult(out);
          tokens = r.usage.outputTokens;
        } catch {
          // an unreadable reply was still billed: charge the flat amount
          tokens = FAILED_CALL_TOKENS;
        }
        meter.add(tokens);
      }
      return out;
    } catch (err) {
      // a call that threw or timed out may have been billed: charged a flat amount and recorded by the route
      meterCall(model, 'failed');
      meter?.failed();
      throw err;
    } finally {
      clearTimeout(timer);
    }
  };
  const callModel = async (model: string, inputs: Inputs): Promise<unknown> => {
    const glm = isGlm(model);
    const asked = typeof inputs.max_tokens === 'number' ? inputs.max_tokens : 0;
    const first: Inputs = glm
      ? {
          ...inputs,
          reasoning_effort: inputs.reasoning_effort ?? GLM_REASONING_EFFORT,
          max_tokens: Math.max(asked, MIN_OUTPUT_TOKENS),
        }
      : inputs;
    const raw = await runInTime(model, first);
    const verdict = isEmptyReply(raw);
    if (!verdict.empty) return raw;
    const budgetLeft = retries < MAX_EMPTY_RETRIES && mayRetry();
    const base = {
      model,
      locale: localeOf(inputs),
      maxTokens: typeof first.max_tokens === 'number' ? first.max_tokens : 0,
      reasoningEffort: typeof first.reasoning_effort === 'string' ? first.reasoning_effort : 'none',
    };
    log({
      ...base,
      attempt: 1,
      outputTokens: verdict.outputTokens,
      truncated: verdict.outputTokens >= base.maxTokens,
    });
    // the turn's one retry is spent: the empty reply is returned and the engine shows its failure message
    if (!budgetLeft) return raw;
    retries++;
    // A bounded retry that CHANGES the request: a bigger cap, reasoning forced to the lowest level on a reasoning model, and a rule that says to
    // answer now (the same request with more room is the request that just spent its room thinking).
    const retry: Inputs = {
      ...withLanguage(first, LANG_RULE.answerNow),
      // A small-cap call (the 60-token classifier) is only doubled; an answer/plan call on a reasoning model gets the full retry cap.
      max_tokens: glm
        ? Math.max(RETRY_OUTPUT_TOKENS, base.maxTokens * 2)
        : base.maxTokens > 0
          ? base.maxTokens * 2
          : FALLBACK_RETRY_OUTPUT_TOKENS,
      ...(glm ? { reasoning_effort: GLM_REASONING_EFFORT } : {}),
    };
    let raw2: unknown;
    try {
      raw2 = await runInTime(model, retry);
    } catch (err) {
      if (err instanceof TurnTimeout || err instanceof AssistantCapReached) return raw; // the first (empty, billed) reply: the caller answers with the fallback
      throw err;
    }
    const verdict2 = isEmptyReply(raw2);
    if (verdict2.empty)
      log({
        ...base,
        attempt: 2,
        maxTokens: retry.max_tokens as number,
        outputTokens: verdict2.outputTokens,
        truncated: verdict2.outputTokens >= (retry.max_tokens as number),
      });
    return addUsage(raw2, raw);
  };
  const guarded: AiBinding = {
    async run(model, inputs) {
      if (isStructuredCall(inputs)) return callModel(model, inputs);
      const locale = turnLocale ?? localeOf(inputs);
      // The engine's register step re-asks with the good answer + a nudge and keeps the first answer when this call comes back empty: so an empty
      // reply there stays empty (the sentence below would replace a good answer).
      const rewrite = isRewriteCall(inputs);
      if (rewrite) {
        // The engine wants a rewrite of every Arabic answer without an Egyptian marker word ("عندك 12 طلب"): a second full model call for a plain sentence.
        // Only formal or non-Arabic text is worth the wait; otherwise the first answer stands.
        const rs = registerScore(String(msgsOf(inputs).at(-2)?.content ?? ''), 'ar');
        if ((!rs.msaMarkers.length && !rs.englishFirst && rs.arabicRatio >= 0.6) || !mayRetry())
          return failureReply();
      }
      const fail = async (...billed: unknown[]): Promise<unknown> => {
        if (rewrite) return failureReply(...billed);
        links?.onFallback?.();
        const reply = fallbackReply(locale, inputs, ...billed);
        const better = await helpfulFallback(locale, inputs, links);
        return better ? withAnswerText(reply, better) : reply;
      };
      /** null = the turn's time ran out. */
      const ask = async (rules: string): Promise<unknown> => {
        try {
          return await callModel(model, withLanguage(withLanguage(inputs, rules), LANG_RULE.style));
        } catch (err) {
          if (err instanceof TurnTimeout || err instanceof AssistantCapReached) return null;
          throw err;
        }
      };
      const first = await ask(LANG_RULE[locale]);
      // Nothing came back (in time, or even after the retry): never an empty reply (the engine would show "the answer came back empty").
      if (first === null) return fail();
      if (isEmptyReply(first).empty) return fail(first);
      const text1 = answerText(first);
      if (text1 === null) return first;
      // The language and the slot are judged on what the model wrote; the markup is removed from what ships, and what ships is whole sentences.
      const prepare = async (raw: unknown, text: string): Promise<Finished> => {
        const plain = await restrictScreens(hideRowIds(plainAnswer(text)), inputs, links);
        const done = links?.finish
          ? await links.finish(plain, inputs, locale, wasCut(raw))
          : { text: plain, damaged: hasEmptySlot(text) };
        if (done.damaged) return done;
        const based = withPriceBasis(done.text, inputs, locale);
        return { ...done, text: withWaitingOrders(based, inputs, locale) };
      };
      const wrongLang1 = isWrongLanguage(text1, locale);
      const emptySlot1 = !wrongLang1 && hasEmptySlot(text1);
      const done1 = wrongLang1 ? null : await prepare(first, text1);
      // a finished answer is marked only once it is ACCEPTED (not a classifier reply, not a wrong-language one): a refused LATER call must not replace it with the cap message
      if (done1 && !done1.damaged && !emptySlot1) {
        meter?.answered();
        return withAnswerText(first, done1.text);
      }
      // No better answer came: the first one, when it reads whole without the sentence that was dropped; else the fallback.
      const settleFor1 = async (...billed: unknown[]): Promise<unknown> => {
        if (!done1 || done1.damaged) return fail(first, ...billed);
        meter?.answered();
        return billed.reduce<unknown>(
          (acc, b) => addUsage(acc, b),
          withAnswerText(first, done1.text)
        );
      };
      const share = arabicShare(text1).share;
      if (languageRetried || !mayRetry()) {
        // the turn's one regenerate is spent: an answer in the other language is a failure, never shipped
        languageLog({ model, share, attempt: 1, outcome: 'failed' });
        return settleFor1();
      }
      languageRetried = true;
      languageLog({ model, share, attempt: 1, outcome: 'regenerate' });
      const second = await ask(
        wrongLang1
          ? locale === 'ar'
            ? LANG_RULE.arStrict
            : LANG_RULE.enStrict
          : LANG_RULE[locale] + (emptySlot1 ? LANG_RULE.slot : LANG_RULE.whole)
      );
      if (second === null) return settleFor1();
      if (isEmptyReply(second).empty) return settleFor1(second);
      const text2 = answerText(second);
      if (text2 === null) return addUsage(second, first);
      const done2 = isWrongLanguage(text2, locale) ? null : await prepare(second, text2);
      if (!done2 || done2.damaged) {
        languageLog({ model, share: arabicShare(text2).share, attempt: 2, outcome: 'failed' });
        return settleFor1(second);
      }
      meter?.answered();
      return addUsage(withAnswerText(second, done2.text), first);
    },
  };
  // A refused call (the day's budget or the turn's call cap) is an EMPTY reply: the engine ends the turn with its failure message and the route
  // replaces it with the friendly cap message (`meter.capHit`). A model call is never made past the cap.
  if (!meter) return guarded;
  return {
    async run(model, inputs) {
      try {
        return await guarded.run(model, inputs);
      } catch (err) {
        if (err instanceof AssistantCapReached) return failureReply();
        throw err;
      }
    },
  };
}
