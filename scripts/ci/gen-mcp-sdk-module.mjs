#!/usr/bin/env node
/**
 * Builds apps/api/src/cf/modules/mcp-sdk.mjs (row 3841): the MCP server SDK bundled on its own, so the API Worker ships it as
 * a separate ES module loaded on the first MCP call, not as part of the main script. Node built-ins stay with the Workers
 * `nodejs_compat` runtime (the CommonJS dependencies `require` them: the header answers that from static imports); `ajv` and `ajv-formats` are the same stand-ins the main bundle aliases (wrangler.jsonc).
 *   node scripts/ci/gen-mcp-sdk-module.mjs          write
 *   node scripts/ci/gen-mcp-sdk-module.mjs --check  exit 1 when the committed file was built from another SDK or zod version
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const OUT_PATH = path.join(ROOT, 'apps/api/src/cf/modules/mcp-sdk.mjs');
const version = name =>
  JSON.parse(readFileSync(path.join(ROOT, 'node_modules', name, 'package.json'), 'utf8')).version;
/** The Node built-ins the bundled dependencies `require`; an ES module has no `require`, so the header gives it one. */
const BUILTINS = ['node:http', 'node:http2', 'node:stream'];
export const banner = () =>
  [
    `/* @modelcontextprotocol/sdk@${version('@modelcontextprotocol/sdk')} zod@${version('zod')} built as a separate Worker module by scripts/ci/gen-mcp-sdk-module.mjs (row 3841). Do not edit. */`,
    ...BUILTINS.map((name, i) => `import * as builtin${i} from '${name}';`),
    `const require = name => ({ ${BUILTINS.map((name, i) => `'${name}': builtin${i}`).join(', ')} })[name];`,
    '',
  ].join('\n');

export async function renderMcpSdkModule() {
  const { build } = await import('esbuild');
  const stubs = path.join(ROOT, 'apps/api/src/cf/stubs');
  const r = await build({
    stdin: {
      contents: [
        "import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';",
        "import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';",
        'export default { McpServer, StreamableHTTPServerTransport };',
      ].join('\n'),
      resolveDir: path.join(ROOT, 'apps/api'),
      loader: 'js',
    },
    bundle: true,
    minify: true,
    format: 'esm',
    platform: 'neutral',
    conditions: ['workerd', 'worker', 'browser'],
    mainFields: ['browser', 'module', 'main'],
    target: 'es2022',
    write: false,
    metafile: true,
    logLevel: 'warning',
    external: [...builtinModules, 'node:*'],
    alias: {
      ajv: path.join(stubs, 'ajv.ts'),
      'ajv-formats': path.join(stubs, 'ajv-formats.ts'),
    },
  });
  const code = Buffer.from(r.outputFiles[0].contents).toString('utf8');
  // every built-in a CommonJS dependency `require`s must be in the header, or the call answers `undefined` at run time
  const unknown = Object.values(r.metafile.inputs)
    .flatMap(input => input.imports)
    .filter(i => i.external && i.kind === 'require-call' && !BUILTINS.includes(i.path))
    .map(i => i.path);
  if (unknown.length > 0) throw new Error(`add to BUILTINS: ${[...new Set(unknown)].join(', ')}`);
  return banner() + code;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv.includes('--check')) {
    if (!readFileSync(OUT_PATH, 'utf8').startsWith(banner())) {
      console.error(`${OUT_PATH} is out of date: run node scripts/ci/gen-mcp-sdk-module.mjs`);
      process.exit(1);
    }
  } else {
    const next = await renderMcpSdkModule();
    writeFileSync(OUT_PATH, next);
    console.log(`wrote ${OUT_PATH} (${next.length} B)`);
  }
}
