/** Row 3841: if the MCP SDK module cannot be loaded, an MCP call is a plain 5xx, never an empty or made-up answer. */
import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

vi.mock('@api/lib/lazy-modules', () => ({
  loadMcpSdk: () => Promise.reject(new Error('No such module "cf/modules/mcp-sdk.mjs"')),
}));
vi.mock('@api/mcp/resolve-store', () => ({
  resolveStoreBySlug: async () => ({ id: 's1', name: 'A', slug: 'a', currency: 'EGP' }),
}));
vi.mock('@api/mcp/agent-auth', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveAgentAuth: async () => ({ token: '', clientId: 'anon', scopes: [] }),
}));
vi.mock('@api/services/feature.service', () => ({
  featureService: { isFeatureEnabled: async () => true },
}));
vi.mock('@api/middleware/security', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  publicLimiter: (_q: unknown, _s: unknown, next: () => void) => next(),
}));

import mcpRouter from '@api/routes/mcp.routes';
import { errorHandler } from '@api/middleware/error-handler';

describe('MCP when its SDK module fails to load', () => {
  it('answers 500 with an error body', async () => {
    const app = express();
    app.use(express.json());
    app.use('/mcp', mcpRouter);
    app.use(errorHandler);
    const res = await request(app)
      .post('/mcp/a')
      .set('accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    expect(res.status).toBe(500);
    expect(res.body.success).toBe(false);
    expect(res.body.result).toBeUndefined();
  });
});
