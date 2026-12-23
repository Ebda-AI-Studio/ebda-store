import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { McpSdk } from '../lib/lazy-modules';
import type { McpStore } from './resolve-store';
import { merchantMcpServerName } from './server-name';
import { registerAdminReadTools } from './tools/admin-read.tools';
import { registerAdminCustomerMarketingReadTools } from './tools/admin-read-customers-marketing.tools';
import { registerAdminWriteTools } from './tools/admin-write.tools';
import { registerChangeRequestTools } from './tools/admin-change-requests.tools';
import { applyToolPolicy } from './tool-policy';

/**
 * Builds a per-request MCP server for the MERCHANT-ADMIN surface, scoped to a
 * single store.
 *
 * Separate from `buildStoreMcpServer` on purpose, and the separation is the
 * security control, not an organisational preference: the buyer server's
 * `tools/list` is reachable anonymously, so anything registered there is
 * advertised to the world. Keeping the admin tools on their own server behind
 * a router that rejects before the server is built means an unauthenticated
 * caller never learns these tools exist.
 *
 * Phase 1 registered READ tools only. `admin-write.tools.ts` (2026-10-10)
 * adds the first WRITE tools, gated by their own scope (`merchant:write` /
 * `merchant:destructive`) AND a per-store write switch under `merchant_mcp`
 * itself (`merchant_mcp_write` — see merchant-write.ts); destructive tools
 * additionally always wait for the merchant's approval in the dashboard. The scope a tool needs
 * stays visible at its registration site, which is why each concern keeps
 * its own registrar rather than one growing file.
 *
 * `amountsAsText: true` is the in-process admin assistant (`smart-layer/merchant-read.ts`): it replaces every amount by its text,
 * so it must not also be told that the amounts are minor units.
 */
export function buildMerchantMcpServer(
  sdk: McpSdk,
  store: McpStore,
  opts: { amountsAsText?: boolean } = {}
): McpServer {
  const server = new sdk.McpServer({ name: merchantMcpServerName(store.slug), version: '1.0.0' });
  applyToolPolicy(server, store, opts);
  registerAdminReadTools(server, store);
  registerAdminCustomerMarketingReadTools(server, store);
  registerAdminWriteTools(server, store);
  registerChangeRequestTools(server, store);
  return server;
}
