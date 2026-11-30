#!/usr/bin/env node
// Ruling DEMO-REGEN-1: content-hashed names for the five demo stores' media. media.ebda.app/demo/* is served
// `Cache-Control: public, max-age=31536000, immutable`, so a changed image MUST get a new URL. The manifest maps every
// committed asset (scripts/<store>-demo/assets/<name>) to `<stem>.<sha256 first 8 hex><ext>`; the publish job uploads each
// file under `demo/<store>/<hashed>` (add-only) and the seeds resolve every logical name through the manifest.
//
//   node scripts/storedemo/demo-assets-manifest.mjs --write   regenerate scripts/storedemo/demo-assets.manifest.json
//   node scripts/storedemo/demo-assets-manifest.mjs --check   exit 1 when the committed manifest is stale (CI + publish job)
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync, existsSync, lstatSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const DEMO_STORES = ['qamar', 'souq', 'jasmine', 'lamma', 'dahab'];
export const HASH_LEN = 8;
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_SCRIPTS = path.resolve(HERE, '..');
export const MANIFEST_PATH = path.join(HERE, 'demo-assets.manifest.json');
const EXT = /\.(webp|mp4)$/;

/** `linen-abaya-1.webp` + bytes -> `linen-abaya-1.<hash8>.webp`. Same bytes, same name; other bytes, another name. */
export function hashedName(name, bytes) {
  const m = EXT.exec(name);
  if (!m) throw new Error(`demo asset ${name}: only .webp and .mp4 are published`);
  const h = createHash('sha256').update(bytes).digest('hex').slice(0, HASH_LEN);
  return `${name.slice(0, -m[0].length)}.${h}${m[0]}`;
}

/** { 'qamar/linen-abaya-1.webp': { file: 'linen-abaya-1.<hash>.webp', bytes: 12345 } } from the committed asset folders. */
export function buildManifest(scriptsDir = REPO_SCRIPTS) {
  const assets = {};
  for (const store of DEMO_STORES) {
    const dir = path.join(scriptsDir, `${store}-demo`, 'assets');
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir).sort()) {
      if (name.startsWith('.')) continue;
      if (!EXT.test(name)) throw new Error(`${store}-demo/assets/${name}: not a .webp or .mp4`);
      // A symlink or other non-regular file could publish bytes from outside the asset folder: refuse it.
      if (!lstatSync(path.join(dir, name)).isFile())
        throw new Error(`${store}-demo/assets/${name}: not a regular file (symlinks are refused)`);
      const bytes = readFileSync(path.join(dir, name));
      assets[`${store}/${name}`] = { file: hashedName(name, bytes), bytes: bytes.length };
    }
  }
  return { version: 1, assets };
}

export const serialise = m => JSON.stringify(m, null, 2) + '\n';

export function loadManifest(file = MANIFEST_PATH) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** The hashed file name of a logical asset, or a throw (a seed naming an asset that is not committed must fail loudly). */
export function resolveAsset(manifest, store, name) {
  const hit = manifest.assets[`${store}/${name}`];
  if (!hit)
    throw new Error(
      `demo asset ${store}/${name} is not in the manifest (commit the file, run --write)`
    );
  return hit.file;
}

/** Logical name behind a hashed or plain file name of a store, or null. `x.ab12cd34.webp` and `x.webp` -> `x.webp`. */
export function logicalName(file) {
  const m = new RegExp(`^(.+?)(?:\\.[0-9a-f]{${HASH_LEN}})?(\\.(?:webp|mp4))$`).exec(file);
  return m ? m[1] + m[2] : null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fresh = serialise(buildManifest());
  if (process.argv.includes('--write')) {
    writeFileSync(MANIFEST_PATH, fresh);
    console.log(`wrote ${MANIFEST_PATH}`);
  } else if (process.argv.includes('--check')) {
    const cur = existsSync(MANIFEST_PATH) ? readFileSync(MANIFEST_PATH, 'utf8') : '';
    if (cur !== fresh) {
      console.error(
        'demo-assets.manifest.json is stale: run node scripts/storedemo/demo-assets-manifest.mjs --write'
      );
      process.exit(1);
    }
    console.log('demo assets manifest is current');
  } else {
    console.error('usage: --write | --check');
    process.exit(2);
  }
}
