/**
 * Accounts for the stand-in API: made-up people, the identity cookie and the Store cookie as real cookies, and answers that can
 * be held back. Used only by a browser that carries the cookie `e2e_people=<run>`; every other spec keeps its one fixed user.
 *
 *   POST /__people/hold     { end }  hold the answers of one end ('token', 'session')
 *   POST /__people/release           send what is held, the newest answer first, also to a browser that stopped waiting
 *   GET  /__people/log               [{ end, as }] every request and the Store cookie it carried
 */
const runs = new Map();
const runOf = id => {
  if (!runs.has(id)) runs.set(id, { held: new Set(), waiting: [], log: [] });
  return runs.get(id);
};
const b64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const tokenFor = sub => `${b64({ alg: 'none' })}.${b64({ sub, iat: 1, exp: 901 })}.x`;
const cookiesOf = req =>
  Object.fromEntries((req.headers.cookie || '').split(/;\s*/).map(part => part.split('=')));
const cookie = (name, value) => `${name}=${value}; Path=/; HttpOnly; SameSite=Lax`;

/** True = answered here. The CORS headers are already set. */
export function people(req, res, path, body, user) {
  const sent = cookiesOf(req);
  const reply = (status, data, setCookie) => {
    if (setCookie) res.setHeader('Set-Cookie', setCookie);
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify(status < 400 ? { success: true, data } : { success: false, error: data })
    );
    return true;
  };
  const isIdentity = path.startsWith('/accounts/');
  if (!sent.e2e_people) {
    // The one fixed user of the other specs has no identity session.
    return isIdentity ? reply(401, { code: 'NO_SESSION' }) : false;
  }
  const run = runOf(sent.e2e_people);
  if (path === '/__people/hold') {
    run.held.add(body.end);
    return reply(200, {});
  }
  if (path === '/__people/release') {
    run.held.clear();
    run.waiting
      .splice(0)
      .reverse()
      .forEach((send, i) => (i ? setTimeout(send, i * 100) : send()));
    return reply(200, {});
  }
  if (path === '/__people/log') return reply(200, run.log);

  const end = path.split('/').pop();
  const answer = (status, data, setCookie) => {
    if (!run.held.has(end)) return reply(status, data, setCookie);
    run.waiting.push(() => reply(status, data, setCookie));
    return true;
  };
  const grant = id =>
    answer(200, { access_token: tokenFor(id), expires_at: 1 }, cookie('e2e_identity', id));
  run.log.push({ end, as: sent.e2e_store ?? null });

  if (path === '/accounts/token')
    return sent.e2e_identity ? grant(sent.e2e_identity) : answer(401, { code: 'NO_SESSION' });
  if (path === '/accounts/login') return grant(body.email.split('@')[0]);
  if (path === '/api/v1/auth/session') {
    const token = (req.headers.authorization || '').slice(7);
    const id = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sub;
    return answer(200, { user: { ...user, id } }, cookie('e2e_store', id));
  }
  if (path === '/api/v1/auth/me')
    return sent.e2e_store
      ? answer(200, { user: { ...user, id: sent.e2e_store } })
      : answer(401, { code: 'TOKEN_INVALID' });
  return isIdentity ? reply(404, { code: 'NOT_FOUND' }) : false;
}
