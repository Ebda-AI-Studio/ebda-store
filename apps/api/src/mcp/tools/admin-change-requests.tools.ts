import { z } from 'zod/v3';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { McpStore } from '../resolve-store';
import { assertScope, MERCHANT_SCOPES } from '../merchant-auth';
import { requestOutcome } from '../agent-change/engine';
import { ok } from './tool-result';

/**
 * How an assistant learns what happened to a change that was waiting for the merchant: waiting, approved and applied, rejected, expired or
 * cancelled. Scoped to the store and to the SAME key that made the request; another key's request id is a plain "not found". It returns
 * no values from the store, only the status.
 */
export function registerChangeRequestTools(server: McpServer, store: McpStore): void {
  server.registerTool(
    'admin_get_change_request',
    {
      description:
        'Read the outcome of a change that was waiting for the merchant’s approval in your dashboard: waiting, approved and applied, ' +
        'rejected, expired or cancelled. Pass the requestId a write tool returned with status pending_approval.',
      inputSchema: { requestId: z.string().min(1).max(100) },
    },
    // the SDK's request extra: only its auth info is read, and assertScope validates it
    async ({ requestId }: { requestId: string }, extra: { authInfo?: unknown } | undefined) => {
      const auth = assertScope(extra?.authInfo, MERCHANT_SCOPES.read, 'admin_get_change_request');
      if (auth.storeId !== store.id)
        throw new Error(
          'FORBIDDEN: admin_get_change_request: this key does not belong to this store.'
        );
      const out = await requestOutcome(store.id, auth.keyId, requestId);
      if (!out)
        throw new Error('FORBIDDEN: admin_get_change_request: request not found for this key.');
      return ok(out);
    }
  );
}
