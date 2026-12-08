/** AI-ON-BY-DEFAULT-1: a store with no saved assistant mode reads as `act`; the platform cap alone decides how far it goes. */
import { describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ settings: undefined as unknown, row: true }));
vi.mock('@api/lib/repo-factory', () => ({
  storeDb: vi.fn(async () => ({
    store: { findUnique: async () => (db.row ? { settings: db.settings } : null) },
  })),
}));
vi.mock('@api/lib/store-ai-switch', () => ({ isStoreAiEnabled: vi.fn(async () => true) }));
vi.mock('@api/cf/bindings', () => ({ cfBindings: () => undefined }));

import { assistantState, storeModeOf, type readPlatformFlags } from '@api/smart-layer/controls';

type Flags = Awaited<ReturnType<typeof readPlatformFlags>>;
const flags =
  (global: Flags['global'], product: Flags['product'] = {}): (() => Promise<Flags>) =>
  async () => ({ global, product, killedTools: [] });
const S = '11111111-1111-4111-8111-111111111111';
const state = (
  settings: unknown,
  f: Flags['global'],
  extra: Parameters<typeof assistantState>[1] = {}
) => {
  db.settings = settings;
  db.row = true;
  return assistantState(S, { flags: flags(f), ...extra });
};

describe('assistant default mode (AI-ON-BY-DEFAULT-1)', () => {
  it('a new store (empty settings) gets the cap`s mode', async () => {
    const s = await state({}, { mode: 'answer-only' });
    expect(s.controls.mode).toBe('answer-only');
    expect(s.enabled).toBe(true);
    expect(s.storeFlag).toBe('act');
  });

  it('an old store with no saved mode (settings null or other keys only) gets the cap`s mode', async () => {
    expect((await state(null, { mode: 'answer-only' })).controls.mode).toBe('answer-only');
    expect((await state({ currency: 'EGP' }, { mode: 'suggest' })).controls.mode).toBe('suggest');
    expect((await state({ assistantMode: 'garbage' }, { mode: 'act' })).controls.mode).toBe('act');
  });

  it('the cap, not the default, limits a store that never chose', async () => {
    expect((await state({}, { mode: 'act' })).controls.mode).toBe('act');
  });

  it('an explicitly saved off stays off, whatever the cap', async () => {
    const s = await state({ assistantMode: 'off' }, { mode: 'act' });
    expect(s.controls.mode).toBe('off');
    expect(s.reason).toBe('store_mode_off');
  });

  it('an explicitly saved mode is never raised above itself', async () => {
    expect((await state({ assistantMode: 'answer-only' }, { mode: 'act' })).controls.mode).toBe(
      'answer-only'
    );
  });

  it('an UNSET platform cap still means off', async () => {
    const s = await state({}, {});
    expect(s.controls.mode).toBe('off');
    expect(s.reason).toBe('platform_cap_off');
  });

  it('the merchant AI switch off wins', async () => {
    const s = await state({}, { mode: 'act' }, { aiOn: async () => false });
    expect(s.controls.mode).toBe('off');
    expect(s.reason).toBe('store_ai_off');
  });

  it('the kill switches win', async () => {
    expect((await state({}, { mode: 'act', kill: true })).reason).toBe('global_kill');
    db.settings = {};
    const p = await assistantState(S, { flags: flags({ mode: 'act' }, { kill: true }) });
    expect(p.controls.mode).toBe('off');
    expect(p.reason).toBe('product_kill');
  });

  it('a store row that cannot be found is off', async () => {
    db.row = false;
    const s = await assistantState(S, { flags: flags({ mode: 'act' }) });
    expect(s.controls.mode).toBe('off');
    db.row = true;
  });

  it('storeModeOf: only a real mode is kept; anything else is act', () => {
    expect(storeModeOf(undefined)).toBe('act');
    expect(storeModeOf('off')).toBe('off');
    expect(storeModeOf('suggest')).toBe('suggest');
    expect(storeModeOf(5)).toBe('act');
  });
});
