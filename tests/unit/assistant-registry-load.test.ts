import { describe, expect, it, vi } from 'vitest';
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

describe('assistant registry cache (a resolved view only, never a shared promise)', () => {
  const one = {
    id: 'x.one',
    version: 1,
    status: 'live',
    policy: 'free',
    undo: 'none',
    title: { ar: 'اختبار', en: 'Test' },
    appPaths: ['/x'],
  };
  const fresh = async () => {
    vi.resetModules();
    return import('@api/smart-layer/registry');
  };
  it('two parallel first loads both answer', async () => {
    const m = await fresh();
    const src = async () => ({ default: [one] });
    const [a, b] = await Promise.all([m.loadStoreRegistry(src), m.loadStoreRegistry(src)]);
    expect(a.caps.get('x.one')?.title.en).toBe('Test');
    expect(b.caps.get('x.one')?.title.en).toBe('Test');
    expect(m.storeRegistry().caps.size).toBe(1);
  });
  it('a failed first load does not poison the next one; storeRegistry() throws until a load worked', async () => {
    const m = await fresh();
    expect(() => m.storeRegistry()).toThrow('assistant registry not loaded');
    await expect(
      m.loadStoreRegistry(async () => {
        throw new Error('boom');
      })
    ).rejects.toThrow('assistant registry module failed to load');
    expect(() => m.storeRegistry()).toThrow('assistant registry not loaded');
    const ok = await m.loadStoreRegistry(async () => ({ default: [one] }));
    expect(ok.caps.size).toBe(1);
  });
});
