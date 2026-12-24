/**
 * A settings save waited 5 to 11 s: `bustStoreCaches` cleared a dozen cache entries one after another before it answered.
 * The entries are independent, so they are cleared together, with the store directory still dropped before and after them.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const c = vi.hoisted(() => ({
  started: [] as string[],
  release: [] as Array<() => void>,
  failing: null as string | null,
  held: true,
  purged: 0,
  tags: [] as string[],
}));
const clear = vi.hoisted(() => (key: string) => {
  c.started.push(key);
  if (key === c.failing) return Promise.reject(new Error(`could not clear ${key}`));
  if (!c.held) return Promise.resolve();
  return new Promise<void>(resolve => c.release.push(resolve));
});
vi.mock('../../apps/api/src/lib/public-cache', async importOriginal => ({
  ...(await importOriginal<object>()),
  invalidateCached: clear,
  invalidateCachedPrefix: clear,
}));
vi.mock('../../apps/api/src/lib/revalidate-storefront', () => ({
  revalidateStorefront: (purge: { tags: string[] }) => {
    c.purged++;
    c.tags = purge.tags;
  },
}));

const { bustStoreCaches } = await import('../../apps/api/src/services/store.service');
const { invalidateStoreDirectory } = await import('../../apps/api/src/lib/store-directory');

const settle = () => new Promise(resolve => setTimeout(resolve, 0));
/** Lets every held clear finish, including those started by the ones just released. */
async function releaseAll() {
  for (let i = 0; i < 5; i++) {
    c.release.splice(0).forEach(done => done());
    await settle();
  }
}
const directory = (key: string) => key.startsWith('dir:');
const payload = () => c.started.filter(k => !directory(k));
const PAYLOAD = [
  'public:store:store-1',
  'public:store:acme',
  'public:store:resolve:acme.ebda.app',
  'public:store:resolve:shop.example',
  'public:categories:store-1',
  'public:products:store-1:',
];

beforeEach(() => {
  c.started.length = 0;
  c.release.length = 0;
  c.failing = null;
  c.held = true;
  c.purged = 0;
  c.tags = [];
});

describe('bustStoreCaches', () => {
  it('drops the directory together, then the rest together, then the directory again', async () => {
    const done = bustStoreCaches('store-1', 'acme', 'shop.example');
    await settle();
    // the four directory entries of the first pass, none waiting for another, and nothing else yet
    expect(c.started).toHaveLength(4);
    expect(c.started.every(directory)).toBe(true);
    c.release.splice(0).forEach(finish => finish());
    await settle();
    expect(payload()).toEqual(expect.arrayContaining(PAYLOAD));
    expect(payload()).toHaveLength(PAYLOAD.length + 1); // and the layout entry
    expect(c.started.filter(directory)).toHaveLength(4);
    expect(c.purged).toBe(0);
    await releaseAll();
    await done;
    expect(c.started.filter(directory)).toHaveLength(8);
    expect(c.purged).toBe(1);
  });

  it('one clear that fails does not stop the others, and its error still comes out', async () => {
    c.held = false;
    c.failing = 'public:store:acme';
    await expect(bustStoreCaches('store-1', 'acme', 'shop.example')).rejects.toThrow(
      'could not clear public:store:acme'
    );
    expect(payload()).toEqual(expect.arrayContaining(PAYLOAD));
    expect(c.started.filter(directory)).toHaveLength(8);
    expect(c.purged).toBe(1);
  });

  it('a tag the caller adds reaches the storefront purge', async () => {
    c.held = false;
    await bustStoreCaches('store-1', 'acme', 'shop.example', {}, ['pages:store-1']);
    expect(c.tags).toEqual(['layout:store-1', 'pages:store-1']);
  });
});

describe('invalidateStoreDirectory', () => {
  it('a failed entry does not keep the others', async () => {
    c.held = false;
    await invalidateStoreDirectory('store-1', 'acme', 'shop.example');
    const all = [...c.started];
    c.started.length = 0;
    c.failing = all[0];
    await expect(invalidateStoreDirectory('store-1', 'acme', 'shop.example')).rejects.toThrow(
      'could not clear'
    );
    expect(c.started).toEqual(all);
  });
});
