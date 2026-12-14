/**
 * ESM loader hooks for scripts/ci/esbuild-utf8.cjs. On Node 22 (CI) an ESM `import { build } from 'esbuild'` loads the CJS
 * package WITHOUT going through Module._load, so the CJS hook alone never sees OpenNext's esbuild pass (Node 26 does). This
 * redirects every ESM import of an esbuild entry file to a tiny wrapper that `require`s the real file (which IS hooked) and
 * re-exports it. Anything that is not esbuild's entry file is untouched.
 */
const ENTRY = /[\\/]node_modules[\\/]esbuild[\\/]lib[\\/]main\.js$/;
const SCHEME = 'esbuild-utf8:';
// esbuild's public ESM/CJS surface (lib/main.d.ts); a name missing from the real module makes the import fail loudly.
const NAMES = [
  'build',
  'buildSync',
  'context',
  'transform',
  'transformSync',
  'formatMessages',
  'formatMessagesSync',
  'analyzeMetafile',
  'analyzeMetafileSync',
  'initialize',
  'stop',
  'version',
];

export async function resolve(specifier, context, nextResolve) {
  const resolved = await nextResolve(specifier, context);
  if (
    resolved.url.startsWith('file:') &&
    ENTRY.test(decodeURIComponent(new URL(resolved.url).pathname))
  ) {
    return {
      url: `${SCHEME}${encodeURIComponent(resolved.url)}`,
      shortCircuit: true,
      format: 'module',
    };
  }
  return resolved;
}

export async function load(url, context, nextLoad) {
  if (!url.startsWith(SCHEME)) return nextLoad(url, context);
  const real = new URL(decodeURIComponent(url.slice(SCHEME.length)));
  const file = decodeURIComponent(real.pathname);
  const source = [
    "import { createRequire } from 'node:module';",
    `const real = createRequire(${JSON.stringify(real.href)})(${JSON.stringify(file)});`,
    ...NAMES.map(n => `export const ${n} = real.${n};`),
    'export default real;',
  ].join('\n');
  return { format: 'module', source, shortCircuit: true };
}
