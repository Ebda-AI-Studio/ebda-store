import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod/v3';
import { banner } from '../../../scripts/ci/gen-mcp-sdk-module.mjs';

// Row 3841: the MCP server SDK is a separate Worker module with its own copy of zod. The tools are built with OUR zod, so the
// module must describe and validate them exactly as the package does. On the built Worker: merchant-mcp-do.test.ts.
const ROOT = join(__dirname, '../../..');
const PATH = join(ROOT, 'apps/api/src/cf/modules/mcp-sdk.mjs');
const load = async () =>
  (
    (await import(/* @vite-ignore */ pathToFileURL(PATH).href)) as {
      default: { McpServer: typeof McpServer };
    }
  ).default;

async function answers(Server: typeof McpServer) {
  const server = new Server({ name: 'x', version: '1' });
  server.tool(
    'add',
    'Adds to the cart',
    { sku: z.string().describe('the product code'), qty: z.number().int().min(1).optional() },
    async a => ({ content: [{ type: 'text' as const, text: `${a.sku}:${a.qty ?? 1}` }] })
  );
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'c', version: '1' });
  await Promise.all([server.connect(a), client.connect(b)]);
  const out = {
    list: await client.listTools(),
    ok: await client.callTool({ name: 'add', arguments: { sku: 's1', qty: 2 } }),
    bad: await client.callTool({ name: 'add', arguments: { qty: 0 } }),
  };
  await client.close();
  return out;
}

describe('the MCP SDK Worker module', () => {
  it('was built from the installed SDK and zod versions', () => {
    expect(readFileSync(PATH, 'utf8').startsWith(banner())).toBe(true);
  });

  it('lists, answers and refuses exactly as the package does', async () => {
    const want = await answers(McpServer);
    expect(want.list.tools[0]!.inputSchema.properties).toHaveProperty(
      'sku.description',
      'the product code'
    );
    expect(want.bad.isError).toBe(true);
    expect(await answers((await load()).McpServer)).toEqual(want);
  });

  it('is not bundled into the main script: nothing imports the server class or transport as a value', () => {
    for (const f of ['mcp/store-mcp-server.ts', 'mcp/merchant-mcp-server.ts'])
      expect(readFileSync(join(ROOT, 'apps/api/src', f), 'utf8')).toContain(
        "import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';"
      );
    expect(readFileSync(join(ROOT, 'apps/api/src/lib/lazy-modules.ts'), 'utf8')).toContain(
      "for (const spec of ['./cf/modules/mcp-sdk.mjs', '../cf/modules/mcp-sdk.mjs'])"
    );
  });
});
