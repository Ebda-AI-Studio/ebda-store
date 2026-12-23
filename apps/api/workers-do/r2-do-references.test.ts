// "Is this image still used?" is asked before an R2 object is deleted. For a store on its Durable Object the answer comes
// from the store database and from D1. These cases run the real readers against both, so a column in the shared registry
// that the schema does not have fails here. Copied from tests/integration/r2-reference-registry.test.ts (row 1083).
import { beforeAll, describe, expect, it } from 'vitest';
import { collectDoStoreReferencedKeys } from '../src/lib/r2-do-references';
import { platformD1ReferencedKeys } from '../src/lib/r2-platform-d1-references';
import { inStore, liveStore, setUpPlatform, sql } from './do-store-harness';

const S = '6b000000-0000-4000-8000-000000000004';
const PUBLIC = 'https://pub-r2refs.r2.dev';
const toKey = (url: string) => (url.startsWith(`${PUBLIC}/`) ? url.slice(PUBLIC.length + 1) : null);
const keys = {
  icon: 'stores/moved/pwa/icon192-v1.png',
  block: 'pages/moved/block.webp',
  blogInline: 'pages/moved/inline.jpg',
  orphan: 'misc/moved/nobody.png',
};

beforeAll(async () => {
  await setUpPlatform();
  await liveStore(S);
  await sql(
    S,
    `INSERT OR REPLACE INTO store_config (store_id, pwa_settings) VALUES (?, ?)`,
    S,
    JSON.stringify({ appName: 'Shop', icon192: `${PUBLIC}/${keys.icon}` })
  );
  await sql(
    S,
    `INSERT INTO store_pages (id, store_id, slug, content_blocks) VALUES ('page', ?, 'about', ?)`,
    S,
    JSON.stringify([{ type: 'image', url: `${PUBLIC}/${keys.block}` }])
  );
  await sql(
    S,
    `INSERT INTO blog_posts (id, store_id, slug, title, content) VALUES ('post', ?, 'post', 'Post', ?)`,
    S,
    `<p>Look <img src="${PUBLIC}/${keys.blogInline}"></p>`
  );
});

describe('the reference readers for a store on its Durable Object', () => {
  it('a CMS image block and an inline blog image are referenced; an unused key is not', async () => {
    const found = await inStore(S, () => collectDoStoreReferencedKeys(S, toKey));
    expect(found).not.toBeNull();
    for (const key of [keys.block, keys.blogInline]) expect(found!.has(key), key).toBe(true);
    expect(found!.has(keys.orphan)).toBe(false);
  });

  // The PWA icon address sits in the store database (store_config), read since row 4087.
  it('a PWA icon of the store is referenced', async () => {
    const found = await inStore(S, () => collectDoStoreReferencedKeys(S, toKey));
    expect(found!.has(keys.icon)).toBe(true);
  });

  it('every registered platform column can be read from D1', async () => {
    await expect(platformD1ReferencedKeys(toKey)).resolves.toBeInstanceOf(Set);
  });
});
