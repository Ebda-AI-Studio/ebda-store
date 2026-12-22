import { describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/cloudflare', () => ({ captureMessage: vi.fn() }));
vi.mock('@api/lib/logger', () => ({ default: { debug: vi.fn(), warn: vi.fn() } }));

import { reportToolEvent } from '@api/smart-layer/tool-events';

/** tool-events.ts writes one offered list in this many turns. */
const OFFERED_SAMPLE = 20;

const sinks = (random = 0.5) => ({
  logger: { debug: vi.fn(), warn: vi.fn() },
  captureMessage: vi.fn(),
  random: () => random,
});

describe('assistant tool events', () => {
  it('a failed tool goes to the log and to Sentry with tags only (tool, code, stage, store)', () => {
    const s = sinks();
    reportToolEvent(
      {
        kind: 'failed',
        storeId: 'st_1',
        tool: 'inventory_adjust',
        stage: 'preview',
        code: 'E_BOOM',
      },
      s as never
    );
    expect(s.captureMessage).toHaveBeenCalledWith('assistant tool failed', {
      level: 'warning',
      tags: { tool: 'inventory_adjust', code: 'E_BOOM', stage: 'preview', store: 'st_1' },
    });
    expect(s.logger.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(s.logger.warn.mock.calls)).not.toMatch(/message|text|@/);
  });

  it('a tool that was not offered is reported with the fixed code and stage', () => {
    const s = sinks();
    reportToolEvent(
      { kind: 'not_available', storeId: 'st_1', tool: 'inventory_adjust' },
      s as never
    );
    expect(s.captureMessage).toHaveBeenCalledWith('assistant tool not available', {
      level: 'warning',
      tags: { tool: 'inventory_adjust', code: 'tool_not_available', stage: 'offer', store: 'st_1' },
    });
  });

  it('the offered list goes to the debug log only, one turn in OFFERED_SAMPLE, and never to Sentry', () => {
    const kept = sinks(0);
    reportToolEvent({ kind: 'offered', storeId: 'st_1', tools: ['help_search'] }, kept as never);
    expect(kept.logger.debug).toHaveBeenCalledTimes(1);
    const skipped = sinks(1 / OFFERED_SAMPLE + 0.001);
    reportToolEvent({ kind: 'offered', storeId: 'st_1', tools: ['help_search'] }, skipped as never);
    expect(skipped.logger.debug).not.toHaveBeenCalled();
    expect(kept.captureMessage).not.toHaveBeenCalled();
  });

  it('a sink that throws never breaks the turn', () => {
    const s = sinks();
    s.captureMessage.mockImplementation(() => {
      throw new Error('sentry down');
    });
    expect(() =>
      reportToolEvent({ kind: 'not_available', storeId: 'st_1', tool: 'x' }, s as never)
    ).not.toThrow();
  });
});
