/**
 * The retired "force-*" product name must never come back in a PUBLIC MCP answer. `initialize` returns
 * `serverInfo.name` to every AI client (it said `force-store-<slug>` in production until this guard); the server card
 * and the skill manifest are public too. Cookie / storage keys (`force-language`, `force-cookie-consent`) are NOT public
 * responses and are deliberately left alone (renaming them would drop visitors' saved language and consent).
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

vi.mock('@ebda/database', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  prisma: new Proxy({}, { get: () => new Proxy({}, { get: () => vi.fn() }) }),
}));
vi.mock('@api/middleware/security', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@api/lib/logger', () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { buildStoreMcpServer } from '@api/mcp/store-mcp-server';
import { buildMerchantMcpServer } from '@api/mcp/merchant-mcp-server';
import { renderStoreMcpSkills } from '@ebda/shared';
import { mcpSdk } from '../helpers/mcp-sdk';

const store = { id: 's1', name: 'Store A', slug: 'store-a', currency: 'EGP', domain: null };
const RETIRED = /\bforce[-_ ]?(store|merchant|ai|mcp)\b/i;

async function announcedName(server: ReturnType<typeof buildStoreMcpServer>) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'guard', version: '1' });
  await Promise.all([server.connect(a), client.connect(b)]);
  const name = client.getServerVersion()?.name ?? '';
  await client.close();
  return name;
}

describe('public MCP answers carry the Ebda name, never the retired one', () => {
  it('the shopper server answers initialize with ebda-store-<slug>', async () => {
    const name = await announcedName(buildStoreMcpServer(mcpSdk, store));
    expect(name).toBe('ebda-store-store-a');
    expect(name).not.toMatch(RETIRED);
  });

  it('the merchant server answers initialize with ebda-merchant-<slug>', async () => {
    const name = await announcedName(buildMerchantMcpServer(mcpSdk, store));
    expect(name).toBe('ebda-merchant-store-a');
    expect(name).not.toMatch(RETIRED);
  });

  it('the public skill manifest has no retired name', () => {
    const out = JSON.stringify(
      renderStoreMcpSkills({
        storeName: 'Store A',
        storeNameAr: 'متجر أ',
        mcpUrl: 'https://api.test/mcp/store-a',
      })
    );
    expect(out).not.toMatch(RETIRED);
  });

  it('the files that build public MCP / discovery answers do not mention the retired name', () => {
    for (const f of [
      'apps/api/src/mcp/store-mcp-server.ts',
      'apps/api/src/mcp/merchant-mcp-server.ts',
      'apps/api/src/mcp/server-name.ts',
      'apps/web/src/lib/agent-mcp-discovery.ts',
    ])
      expect(readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8'), f).not.toMatch(RETIRED);
  });
});
