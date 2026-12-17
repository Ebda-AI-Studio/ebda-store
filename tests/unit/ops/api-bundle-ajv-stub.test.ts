import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import Ajv, { AjvNotAvailableOnWorkerError } from '../../../apps/api/src/cf/stubs/ajv';
import addFormats from '../../../apps/api/src/cf/stubs/ajv-formats';

// Plan docs/plans/2026-12-17-api-bundle-headroom.md: wrangler.jsonc aliases `ajv` and `ajv-formats` to stand-ins, because the MCP SDK
// builds an Ajv in every `Server` constructor and reads it only in `elicitInput`. This pins the wiring and the facts the stand-ins rely
// on, so a new SDK that validates somewhere else fails here instead of failing in production. That the BUILT worker.js carries no ajv is
// BANNED_BUNDLE_INPUTS on the real build (scripts/ci/worker-startup-budget.mjs); that the tools still answer, and refuse bad input,
// on the built Worker is apps/api/workers-test/merchant-mcp-do.test.ts.
const ROOT = join(__dirname, '../../..');
const SDK = join(ROOT, 'node_modules/@modelcontextprotocol/sdk');

function walk(dir: string, skip: (rel: string) => boolean): string[] {
  return readdirSync(dir).flatMap(n => {
    const p = join(dir, n);
    if (skip(relative(SDK, p))) return [];
    return statSync(p).isDirectory() ? walk(p, skip) : n.endsWith('.js') ? [p] : [];
  });
}
const sdkFiles = () =>
  walk(join(SDK, 'dist/esm'), rel => /(^|\/)(examples|client|cli\.js)(\/|$)/.test(rel));

describe('the ajv stand-ins for the API Worker', () => {
  it('wrangler.jsonc aliases exactly `ajv` and `ajv-formats` to them, and the files exist', () => {
    const wrangler = readFileSync(join(ROOT, 'apps/api/wrangler.jsonc'), 'utf8');
    expect(wrangler).toMatch(/"ajv":\s*"\.\/src\/cf\/stubs\/ajv\.ts"/);
    expect(wrangler).toMatch(/"ajv-formats":\s*"\.\/src\/cf\/stubs\/ajv-formats\.ts"/);
    expect(existsSync(join(ROOT, 'apps/api/src/cf/stubs/ajv.ts'))).toBe(true);
    expect(existsSync(join(ROOT, 'apps/api/src/cf/stubs/ajv-formats.ts'))).toBe(true);
  });

  it('what the SDK does with them at construction works: new Ajv(options), addFormats(ajv), nothing thrown', () => {
    const ajv = new Ajv({
      strict: false,
      validateFormats: true,
      validateSchema: false,
      allErrors: true,
    });
    expect(() => addFormats()).not.toThrow();
    expect(ajv.getSchema()).toBeUndefined();
  });

  it('anything that would really validate throws a named error that points at the stand-in', () => {
    const ajv = new Ajv();
    expect(() => ajv.compile()).toThrow(AjvNotAvailableOnWorkerError);
    expect(() => ajv.validate()).toThrow(/stubs\/ajv\.ts/);
  });

  it('was checked against the SDK installed now: a new version must be looked at again', () => {
    const v = JSON.parse(readFileSync(join(SDK, 'package.json'), 'utf8')).version;
    expect(v).toBe('1.32.2');
  });

  it('in the SDK the validator is read in exactly one place, Server.elicitInput', () => {
    const reads = sdkFiles().flatMap(f =>
      readFileSync(f, 'utf8')
        .split('\n')
        .map((line, i) => ({ f: relative(SDK, f), line, i }))
        .filter(x => /\.getValidator\(|_jsonSchemaValidator\.(?!getValidator)/.test(x.line))
    );
    expect(reads.map(x => x.f)).toEqual(['dist/esm/server/index.js']);
    expect(reads).toHaveLength(1);
    // that one read is inside elicitInput
    const text = readFileSync(join(SDK, 'dist/esm/server/index.js'), 'utf8');
    const start = text.indexOf('async elicitInput(');
    const next = text.indexOf('\n    async ', start + 10);
    expect(start).toBeGreaterThan(0);
    expect(text.slice(start, next > 0 ? next : undefined)).toContain('getValidator(');
  });

  it('the only SDK files that import ajv or ajv-formats are the validation provider and its index', () => {
    const importers = sdkFiles()
      .filter(f => /from ['"](ajv|ajv-formats)['"]/.test(readFileSync(f, 'utf8')))
      .map(f => relative(SDK, f))
      .sort();
    expect(importers).toEqual(['dist/esm/validation/ajv-provider.js']);
  });

  it('our code never elicits and never passes a validator of its own', () => {
    const roots = ['apps/api/src', 'packages/shared/src', 'packages/repo/src'].map(r =>
      join(ROOT, r)
    );
    const hits: string[] = [];
    const scan = (dir: string) => {
      for (const n of readdirSync(dir)) {
        const p = join(dir, n);
        if (statSync(p).isDirectory()) {
          if (n !== 'node_modules') scan(p);
        } else if (/\.(ts|tsx)$/.test(n) && !p.includes('/cf/stubs/') && !/\.test\./.test(n)) {
          if (
            /elicitInput|jsonSchemaValidator|AjvJsonSchemaValidator/.test(readFileSync(p, 'utf8'))
          )
            hits.push(relative(ROOT, p));
        }
      }
    };
    roots.forEach(scan);
    expect(hits).toEqual([]);
  });
});
