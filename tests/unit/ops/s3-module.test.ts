import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { banner } from '../../../scripts/ci/gen-s3-module.mjs';

// Row 3841: the S3 client and presigner are a separate Worker module, loaded on first use. On the built Worker:
// apps/api/workers-test/s3-xml.test.ts and the jobs that call loadS3. Staying out of worker.js: BANNED_BUNDLE_INPUTS.
const ROOT = join(__dirname, '../../..');
const PATH = join(ROOT, 'apps/api/src/cf/modules/aws-s3.mjs');
const load = async () =>
  (await import(
    /* @vite-ignore */ pathToFileURL(PATH).href
  )) as typeof import('../../../apps/api/src/lib/s3-bundle');

const config = {
  region: 'auto',
  endpoint: 'https://s3.example.test',
  forcePathStyle: true,
  credentials: { accessKeyId: 'test-key', secretAccessKey: 'test-secret' },
};

afterEach(() => vi.unstubAllGlobals());

describe('the S3 Worker module', () => {
  it('was built from the installed SDK versions', () => {
    expect(readFileSync(PATH, 'utf8').startsWith(banner())).toBe(true);
  });

  // The Worker gets the module's exports, Node the whole packages: a command added to s3-bundle.ts without running
  // the generator would pass tsc and fail only in production.
  it('exports exactly what src/lib/s3-bundle.ts exports', async () => {
    const source = await import('../../../apps/api/src/lib/s3-bundle');
    expect(Object.keys(await load()).sort()).toEqual(Object.keys(source).sort());
  });

  it('reads an XML listing without DOMParser, which Workers do not have', async () => {
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(
          '<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>a/1.png</Key><Size>7</Size></Contents></ListBucketResult>',
          { status: 200, headers: { 'content-type': 'application/xml' } }
        )
    );
    const { S3Client, ListObjectsV2Command } = await load();
    const out = await new S3Client(config).send(new ListObjectsV2Command({ Bucket: 'b' }));
    expect(out.Contents?.map(o => [o.Key, o.Size])).toEqual([['a/1.png', 7]]);
  });

  it('signs a download link', async () => {
    const { S3Client, GetObjectCommand, getSignedUrl } = await load();
    const url = await getSignedUrl(
      new S3Client(config),
      new GetObjectCommand({ Bucket: 'b', Key: 'a/1.png' }),
      { expiresIn: 60 }
    );
    expect(url).toMatch(
      /^https:\/\/s3\.example\.test\/b\/a\/1\.png\?.*X-Amz-Signature=[0-9a-f]{64}/
    );
  });

  it('is loaded by name at run time, so the bundler cannot pull it into the main script', () => {
    const src = readFileSync(join(ROOT, 'apps/api/src/lib/lazy-modules.ts'), 'utf8');
    expect(src).toContain(
      "for (const spec of ['./cf/modules/aws-s3.mjs', '../cf/modules/aws-s3.mjs'])"
    );
    // a type-only `typeof import('./s3-bundle')` is fine; a run-time import of it would be inlined into worker.js
    expect(src).not.toMatch(/=>\s*import\('\.\/s3-bundle/);
  });
});
