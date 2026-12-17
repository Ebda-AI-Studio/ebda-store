import { describe, expect, it } from 'vitest';
import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { createRequire } from 'node:module';
import * as semverStandIn from '../../apps/api/src/cf/stubs/semver';

// Plan docs/plans/2026-12-17-api-bundle-headroom.md. The API Worker is built with `semver` replaced by a stand-in
// (apps/api/src/cf/stubs/semver.ts) that only answers jsonwebtoken's three Node-version questions. Those answers switch whole
// features inside jsonwebtoken (PS* algorithms, the EC curve check, the RSA-PSS key parameters), so the sign-in and token
// behaviour is pinned here twice, with the real semver and with the stand-in: every case must come out the same.
// HS256 is what the API signs and verifies everywhere (middleware/auth.ts, security.ts, session-tokens.ts, mfa, passkey, staff
// invite, socket); RS256 is the Search Console service-account assertion (answer-engine/gsc-client.ts). PS256 and the RSA-PSS key
// are the paths the semver answers decide.
const nodeRequire = createRequire(import.meta.url);
type Jwt = typeof import('jsonwebtoken');

/** A fresh jsonwebtoken, optionally with the stand-in answering `require('semver')` for it. */
function loadJwt(useStandIn: boolean): { jwt: Jwt; flags: boolean[] } {
  for (const k of Object.keys(nodeRequire.cache))
    if (/\/node_modules\/(jsonwebtoken|semver)\//.test(k)) delete nodeRequire.cache[k];
  if (useStandIn) {
    const path = nodeRequire.resolve('semver');
    nodeRequire.cache[path] = {
      id: path,
      filename: path,
      loaded: true,
      exports: { satisfies: semverStandIn.satisfies, default: semverStandIn },
      children: [],
      paths: [],
    } as unknown as NodeJS.Module;
  }
  const jwt = nodeRequire('jsonwebtoken') as Jwt;
  // the module values the semver answers decide, read from THIS load
  const flags = ['psSupported', 'asymmetricKeyDetailsSupported', 'rsaPssKeyDetailsSupported'].map(
    m => nodeRequire(`jsonwebtoken/lib/${m}`) as boolean
  );
  for (const k of Object.keys(nodeRequire.cache))
    if (/\/node_modules\/(jsonwebtoken|semver)\//.test(k)) delete nodeRequire.cache[k]; // the next load starts clean
  return { jwt, flags };
}

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const rsa = (bits: number) => generateKeyPairSync('rsa', { modulusLength: bits });
const pem = (k: KeyObject, kind: 'public' | 'private') =>
  k
    .export(kind === 'public' ? { type: 'spki', format: 'pem' } : { type: 'pkcs8', format: 'pem' })
    .toString();

const key2048 = rsa(2048);
const other2048 = rsa(2048);
const key1024 = rsa(1024);
const pss = (hash: string) =>
  generateKeyPairSync('rsa-pss', {
    modulusLength: 2048,
    hashAlgorithm: hash,
    mgf1HashAlgorithm: hash,
    saltLength: 32,
  });
const pssSha256 = pss('sha256');

describe.each([
  ['the real semver', false],
  ['the stand-in', true],
])('jsonwebtoken with %s', (_name, useStandIn) => {
  const { jwt, flags } = loadJwt(useStandIn);

  it('the three feature switches are on (this Node, and workerd, are new enough)', () => {
    expect(flags).toEqual([true, true, true]);
  });

  describe('HS256, the algorithm the API signs everywhere', () => {
    const secret = 'test-only-'.repeat(6); // long enough for HS256, and no secret-shaped literal
    it('signs and verifies, and gives back the claims', () => {
      const t = jwt.sign({ sub: 'u1', role: 'owner' }, secret, {
        algorithm: 'HS256',
        expiresIn: '5m',
      });
      const claims = jwt.verify(t, secret, { algorithms: ['HS256'] }) as {
        sub: string;
        role: string;
      };
      expect(claims).toMatchObject({ sub: 'u1', role: 'owner' });
    });
    it('refuses a wrong secret', () => {
      const t = jwt.sign({ sub: 'u1' }, secret, { algorithm: 'HS256' });
      expect(() => jwt.verify(t, 'another-secret', { algorithms: ['HS256'] })).toThrow(
        /invalid signature/
      );
    });
    it('refuses an expired token, with the expiry error the auth code branches on', () => {
      const t = jwt.sign({ sub: 'u1', exp: Math.floor(Date.now() / 1000) - 60 }, secret, {
        algorithm: 'HS256',
      });
      expect(() => jwt.verify(t, secret, { algorithms: ['HS256'] })).toThrow(jwt.TokenExpiredError);
    });
    it('refuses a token that is not yet valid', () => {
      const t = jwt.sign({ sub: 'u1', nbf: Math.floor(Date.now() / 1000) + 600 }, secret, {
        algorithm: 'HS256',
      });
      expect(() => jwt.verify(t, secret, { algorithms: ['HS256'] })).toThrow(jwt.NotBeforeError);
    });
    it('refuses alg none, with the algorithms list and without it', () => {
      const unsigned = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: 'admin' })}.`;
      expect(() => jwt.verify(unsigned, secret, { algorithms: ['HS256'] })).toThrow(
        jwt.JsonWebTokenError
      );
      expect(() => jwt.verify(unsigned, secret)).toThrow(jwt.JsonWebTokenError);
      // and an HS256-signed token whose header is rewritten to none keeps no signature that passes
      const signed = jwt.sign({ sub: 'u1' }, secret, { algorithm: 'HS256' }).split('.');
      const forged = `${b64({ alg: 'none', typ: 'JWT' })}.${signed[1]}.${signed[2]}`;
      expect(() => jwt.verify(forged, secret, { algorithms: ['HS256'] })).toThrow(
        jwt.JsonWebTokenError
      );
    });
    it('refuses a token of another algorithm than the list allows', () => {
      const t = jwt.sign({ sub: 'u1' }, secret, { algorithm: 'HS512' });
      expect(() => jwt.verify(t, secret, { algorithms: ['HS256'] })).toThrow(/invalid algorithm/);
    });
  });

  describe.each([
    ['RS256', 'RS256' as const],
    ['PS256', 'PS256' as const],
  ])('%s with an RSA key', (_label, algorithm) => {
    const priv = pem(key2048.privateKey, 'private');
    const pub = pem(key2048.publicKey, 'public');
    it('signs and verifies', () => {
      const t = jwt.sign({ sub: 'svc' }, priv, { algorithm, expiresIn: '5m' });
      expect(jwt.verify(t, pub, { algorithms: [algorithm] })).toMatchObject({ sub: 'svc' });
    });
    it('refuses another key, an expired token and alg none', () => {
      const t = jwt.sign({ sub: 'svc' }, priv, { algorithm });
      expect(() =>
        jwt.verify(t, pem(other2048.publicKey, 'public'), { algorithms: [algorithm] })
      ).toThrow(/invalid signature/);
      const old = jwt.sign({ sub: 'svc', exp: Math.floor(Date.now() / 1000) - 60 }, priv, {
        algorithm,
      });
      expect(() => jwt.verify(old, pub, { algorithms: [algorithm] })).toThrow(
        jwt.TokenExpiredError
      );
      const unsigned = `${b64({ alg: 'none' })}.${b64({ sub: 'svc' })}.`;
      expect(() => jwt.verify(unsigned, pub, { algorithms: [algorithm] })).toThrow(
        jwt.JsonWebTokenError
      );
    });
    it('refuses key confusion: an HS256 token made with the PUBLIC key as the secret', () => {
      const t = jwt.sign({ sub: 'attacker' }, pub, { algorithm: 'HS256' });
      expect(() => jwt.verify(t, pub, { algorithms: [algorithm] })).toThrow(jwt.JsonWebTokenError);
    });
  });

  // The RSA key-size check does NOT depend on a semver answer (sign.js reads `asymmetricKeyDetails.modulusLength` itself); it is
  // here because it is part of what a signed token needs, and it must be the same in both runs.
  it('refuses to sign RS256 with a 1024-bit key', () => {
    expect(() =>
      jwt.sign({ sub: 'x' }, pem(key1024.privateKey, 'private'), { algorithm: 'RS256' })
    ).toThrow(/minimum key size/);
  });

  // The EC curve check IS what asymmetricKeyDetailsSupported (semver `>=15.7.0`) switches on: with the answer wrong, an ES256 token
  // could be signed or verified with a key on the wrong curve.
  it('ES256 needs a P-256 key: a P-384 key is refused for signing and for verifying, a P-256 key works', () => {
    const p256 = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const p384 = generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
    const t = jwt.sign({ sub: 'x' }, pem(p256.privateKey, 'private'), { algorithm: 'ES256' });
    expect(jwt.verify(t, pem(p256.publicKey, 'public'), { algorithms: ['ES256'] })).toMatchObject({
      sub: 'x',
    });
    expect(() =>
      jwt.sign({ sub: 'x' }, pem(p384.privateKey, 'private'), { algorithm: 'ES256' })
    ).toThrow(/requires curve "prime256v1"/);
    expect(() => jwt.verify(t, pem(p384.publicKey, 'public'), { algorithms: ['ES256'] })).toThrow(
      /requires curve "prime256v1"/
    );
    // and ES384 with its own curve works, with the P-256 key it does not
    const t384 = jwt.sign({ sub: 'x' }, pem(p384.privateKey, 'private'), { algorithm: 'ES384' });
    expect(jwt.verify(t384, pem(p384.publicKey, 'public'), { algorithms: ['ES384'] })).toBeTruthy();
    expect(() =>
      jwt.sign({ sub: 'x' }, pem(p256.privateKey, 'private'), { algorithm: 'ES384' })
    ).toThrow(/requires curve "secp384r1"/);
  });

  it('refuses an RSA-PSS key for a hash it was not made for (needs rsaPssKeyDetailsSupported), and accepts the matching one', () => {
    const priv = pem(pssSha256.privateKey, 'private');
    expect(() => jwt.sign({ sub: 'x' }, priv, { algorithm: 'PS512' })).toThrow(
      /RSA-PSS parameters/
    );
    const t = jwt.sign({ sub: 'x' }, priv, { algorithm: 'PS256' });
    expect(
      jwt.verify(t, pem(pssSha256.publicKey, 'public'), { algorithms: ['PS256'] })
    ).toMatchObject({ sub: 'x' });
  });
});
