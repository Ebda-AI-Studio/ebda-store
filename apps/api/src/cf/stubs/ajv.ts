/**
 * Stand-in for `ajv` on the API Worker (wrangler.jsonc alias block; `ajv-formats` has its own stand-in, ajv-formats.ts). Plan
 * docs/plans/2026-12-17-api-bundle-headroom.md.
 *
 * Why: the MCP SDK's `Server` constructor builds a default `AjvJsonSchemaValidator` (`new Ajv(...)` + `addFormats(ajv)`), and that
 * validator is read in exactly one place, `Server.elicitInput` (the server asking the client for form input). Our two MCP servers
 * never elicit, so ajv (136 KB raw, 71 files, about 36 KB gzip) was dead weight and its Ajv instance was built again for every MCP
 * request. Tool arguments are checked by zod inside the SDK's tool handler, not by ajv.
 *
 * Checked against: @modelcontextprotocol/sdk 1.32.2 (validation/ajv-provider.js, server/index.js) and ajv 8.x / ajv-formats 3.x.
 * `tests/unit/ops/api-bundle-ajv-stub.test.ts` fails when the installed SDK version changes, when the SDK reads the validator
 * anywhere but `elicitInput`, or when our code starts to elicit, so this stub is re-checked instead of silently wrong.
 *
 * Behaviour: constructing and `addFormats` do nothing (the SDK does both at construction); anything that would really validate
 * throws `AjvNotAvailableOnWorkerError` naming this file.
 */
// pq-allow(unused-export): test seam, imported by tests/unit/ops/api-bundle-ajv-stub.test.ts
export class AjvNotAvailableOnWorkerError extends Error {
  constructor(what: string) {
    super(
      `ajv is not bundled in the API Worker (${what}); see apps/api/src/cf/stubs/ajv.ts. ` +
        'Server-initiated elicitation needs a real validator: pass `jsonSchemaValidator` and drop the alias.'
    );
    this.name = 'AjvNotAvailableOnWorkerError';
  }
}

export default class Ajv {
  constructor(_options?: unknown) {}
  addFormat(): this {
    return this;
  }
  getSchema(): undefined {
    return undefined;
  }
  compile(): never {
    throw new AjvNotAvailableOnWorkerError('compile');
  }
  validate(): never {
    throw new AjvNotAvailableOnWorkerError('validate');
  }
}
