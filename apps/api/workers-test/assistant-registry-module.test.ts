/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * The assistant's capability registry is its own Worker module (cf/modules/assistant-registry.mjs, design note
 * docs/design/api-bundle-registry-lazy-module.md), not part of worker.js. On the BUILT Worker a wrong specifier or a missing upload would
 * show as an empty tool list. A turn on a real store goes through engineFor -> loadStoreRegistry -> storeAdapter -> checkAdapterContract,
 * which throws when a tool's capability is missing from the registry; so a turn that gets PAST engineFor (the model call is what is
 * unavailable here, not the tools) proves the registry loaded with every capability the tools name.
 *
 * Run: npm run -w apps/api cf:dry-run && npx vitest run --config vitest.workers.config.mts workers-test/assistant-registry-module.test.ts
 */
import { describe, expect, it, beforeAll } from 'vitest';
import { env } from 'cloudflare:workers';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';

const e = env as unknown as { E2E_DB: string };

let shop: Merchant;
describe.skipIf(e.E2E_DB === '1')('assistant registry module on the built Worker', () => {
  beforeAll(async () => {
    shop = await bootstrapMerchant('asstreg');
  });

  it('a turn reaches the engine: the registry module loaded and every tool agrees with it (never an empty tool list)', async () => {
    const r = await call(`/stores/${shop.storeId}/assistant/turn`, {
      method: 'POST',
      token: shop.token,
      body: {
        conversationId: '3f1c9a52-7d0e-4c1b-9a77-0e5d2b8a6c11',
        text: 'what can you do?',
        locale: 'en',
      },
    });
    // The store's assistant mode is `off` by default: the engine answers "not turned on", but only AFTER engineFor built the adapter.
    // A registry that failed to load is a 500 (the message is asserted in tests/unit/assistant-registry-load.test.ts), never a 200 with an empty tool list.
    expect(r.status, r.text.slice(0, 300)).toBe(200);
    expect(r.json?.success).toBe(true);
    expect(r.json?.data?.turnId).toBeTruthy();
  });
});
