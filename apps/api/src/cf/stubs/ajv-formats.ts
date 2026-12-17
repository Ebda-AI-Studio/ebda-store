/**
 * Stand-in for `ajv-formats` on the API Worker, next to the `ajv` stand-in (ajv.ts explains why both go). The MCP SDK calls
 * `addFormats(ajv)` once while it builds its default validator; with no real Ajv there is nothing to add formats to.
 *
 * Checked against: @modelcontextprotocol/sdk 1.32.2 (validation/ajv-provider.js, the only importer in the bundle) and
 * ajv-formats 3.x. The guard test is tests/unit/ops/api-bundle-ajv-stub.test.ts.
 */
export default function addFormats(): void {}
