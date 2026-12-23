/**
 * What the assistant engine tells us about its tools (store row 760: a tool that was cut or that threw used to leave no trace).
 * A `failed` or `not_available` event goes to the log and to Sentry as a message with tags only (tool, code, stage, store id): never the
 * error text, never the merchant's words. `offered` goes to the debug log, one turn in OFFERED_SAMPLE, so a missing tool can be found
 * without a line for every turn. A reporter that throws must not break a turn, so every sink is wrapped.
 */
import * as Sentry from '@sentry/cloudflare';
import logger from '../lib/logger';

/** One turn in this many writes its offered-tool list to the debug log. */
const OFFERED_SAMPLE = 20;

type ToolEventLike =
  | { kind: 'offered'; storeId: string; tools: readonly string[] }
  | { kind: 'not_available'; storeId: string; tool: string }
  | { kind: 'failed'; storeId: string; tool: string; stage: 'read' | 'preview'; code: string };

interface Sinks {
  logger: Pick<typeof logger, 'debug' | 'warn'>;
  captureMessage: (
    message: string,
    hint: { level: 'warning'; tags: Record<string, string> }
  ) => unknown;
  random: () => number;
}

const live: Sinks = {
  logger,
  captureMessage: (m, h) => Sentry.captureMessage(m, h),
  random: Math.random,
};

export function reportToolEvent(e: ToolEventLike, sinks: Sinks = live): void {
  try {
    if (e.kind === 'offered') {
      if (sinks.random() * OFFERED_SAMPLE < 1)
        sinks.logger.debug({ storeId: e.storeId, tools: e.tools }, '[assistant] tools offered');
      return;
    }
    const tags: Record<string, string> = {
      tool: e.tool,
      code: e.kind === 'failed' ? e.code : 'tool_not_available',
      stage: e.kind === 'failed' ? e.stage : 'offer',
      store: e.storeId,
    };
    // key by key: the no-raw-PII guard reads every property of a log call, and refuses an unreviewed spread
    sinks.logger.warn(
      { tool: tags.tool, code: tags.code, stage: tags.stage, store: tags.store },
      e.kind === 'failed' ? '[assistant] tool failed' : '[assistant] tool not available'
    );
    sinks.captureMessage(
      e.kind === 'failed' ? 'assistant tool failed' : 'assistant tool not available',
      { level: 'warning', tags }
    );
  } catch {
    // a broken sink never breaks the merchant's turn
  }
}
