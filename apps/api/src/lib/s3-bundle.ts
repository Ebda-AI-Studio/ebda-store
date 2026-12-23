// The S3 surface the API uses, in ONE module: the entry scripts/ci/gen-s3-module.mjs builds into
// apps/api/src/cf/modules/aws-s3.mjs, which `loadS3` (lazy-modules.ts) loads on the Worker. Naming the
// commands here keeps esbuild's tree-shaking: a whole package is all ~100 commands (+540 KiB).
// Nothing in the Worker may import this file as a value. After a change: run the generator.
export {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
} from '@aws-sdk/client-s3';
export { getSignedUrl } from '@aws-sdk/s3-request-presigner';
