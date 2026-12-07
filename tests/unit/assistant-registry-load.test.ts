import { describe, expect, it } from 'vitest';
import { loadStoreRegistry, readRegistryModule, storeRegistry } from '@api/smart-layer/registry';

// The registry is its own Worker module (design note docs/design/api-bundle-registry-lazy-module.md). A module that does not load, or loads
// empty, must be a clear error: an empty registry would silently give the assistant no tools.
describe('assistant registry module load', () => {
  it('a failed import rejects with the module path in the message (not an empty registry)', async () => {
    await expect(
      readRegistryModule('./cf/modules/assistant-registry.mjs', async () => {
        throw new Error('No such module');
      })
    ).rejects.toThrow(
      'assistant registry module failed to load (./cf/modules/assistant-registry.mjs): No such module'
    );
  });
  it.each([[[]], [undefined], [{ not: 'a list' }]])(
    'an empty or malformed module (%j) rejects',
    async bad => {
      await expect(readRegistryModule('x.mjs', async () => ({ default: bad }))).rejects.toThrow(
        'assistant registry module is empty or malformed (x.mjs)'
      );
    }
  );
  it('the real module loads with the live capabilities and `storeRegistry()` then answers', async () => {
    const view = await loadStoreRegistry();
    expect(view.caps.size).toBeGreaterThan(20);
    expect(storeRegistry()).toBe(view);
  });
});
