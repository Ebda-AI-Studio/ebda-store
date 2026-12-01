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
 */
import { readChatResult, type AiBinding } from '@ebda/shared/smart-layer';
import logger from '../lib/logger';

const GLM_REASONING_EFFORT = 'low';
/** The engine asks for 700 tokens per call; a reasoning model needs head-room for its (low) thinking plus an Arabic answer. */
const MIN_OUTPUT_TOKENS = 1200;
const RETRY_OUTPUT_TOKENS = 4000;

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

const isGlm = (model: string): boolean => /glm/i.test(model);
const hasArabic = (s: string): boolean => /[؀-ۿ]/.test(s);

/** 'ar' | 'en' from the LAST user message, read as a boolean only: the text itself is never copied anywhere. */
function localeOf(inputs: Inputs): 'ar' | 'en' {
  const msgs = Array.isArray(inputs.messages)
    ? (inputs.messages as Array<Record<string, unknown>>)
    : [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m?.role === 'user' && typeof m.content === 'string')
      return hasArabic(m.content) ? 'ar' : 'en';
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

export function guardAssistantAi(ai: AiBinding, log: AssistantAiLog = defaultLog): AiBinding {
  // storeAdapter() is built per request, so this guard lives for ONE turn: at most ONE retry per turn, however many model calls it makes.
  // Worst case per turn = 7 model calls x 1200 (first attempts) + 1 retry x 4000 = 12,400 output tokens (before the fix: 7 x 700 = 4,900).
  let retried = false;
  return {
    async run(model, inputs) {
      const glm = isGlm(model);
      const asked = typeof inputs.max_tokens === 'number' ? inputs.max_tokens : 0;
      const first: Inputs = glm
        ? {
            ...inputs,
            reasoning_effort: inputs.reasoning_effort ?? GLM_REASONING_EFFORT,
            max_tokens: Math.max(asked, MIN_OUTPUT_TOKENS),
          }
        : inputs;
      const raw = await ai.run(model, first);
      const verdict = isEmptyReply(raw);
      if (!verdict.empty) return raw;
      const budgetLeft = !retried;
      const base = {
        model,
        locale: localeOf(inputs),
        maxTokens: typeof first.max_tokens === 'number' ? first.max_tokens : 0,
        reasoningEffort:
          typeof first.reasoning_effort === 'string' ? first.reasoning_effort : 'none',
      };
      log({
        ...base,
        attempt: 1,
        outputTokens: verdict.outputTokens,
        truncated: verdict.outputTokens >= base.maxTokens,
      });
      // the turn's one retry is spent: the empty reply is returned and the engine shows its failure message
      if (!budgetLeft) return raw;
      retried = true;
      // One bounded retry that CHANGES the request: a bigger cap, and reasoning forced to the lowest level on a reasoning model.
      const retry: Inputs = {
        ...first,
        // A small-cap call (the 60-token classifier) is only doubled; an answer/plan call on a reasoning model gets the full retry cap.
        max_tokens: glm ? Math.max(RETRY_OUTPUT_TOKENS, base.maxTokens * 2) : base.maxTokens * 2,
        ...(glm ? { reasoning_effort: GLM_REASONING_EFFORT } : {}),
      };
      const raw2 = await ai.run(model, retry);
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
    },
  };
}
