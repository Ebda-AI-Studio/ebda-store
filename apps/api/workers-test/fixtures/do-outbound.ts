/**
 * The way out of the workers-do lane (vitest.workers-do.config.mts). A test there stubs `fetch` for the hosts it talks to; a call
 * that nothing stubbed ends here and never reaches the internet, and is recorded like one from the built-Worker lane.
 */
import { Response } from 'miniflare';
import { outboundGuard } from './workers-outbound';

/** Answered only when the lane's outbound worker is in place (workers-do/outbound-guard.test.ts asks it). */
export const PROBE_URL = 'https://outbound-guard.invalid/__probe';

/** The recorder's side, in the vitest Node process. */
export function doOutbound(request: { url: string; method: string }): Response {
  if (request.url === PROBE_URL) return Response.json({ guard: true });
  return outboundGuard(request);
}

/**
 * The lane's outbound service. It is a Worker because only a Worker can refuse the way a dead host does: a test uses a reserved
 * name as one, so that call is rejected and not recorded, as in the built-Worker lane.
 */
export const doOutboundWorker = {
  name: 'outbound-stub',
  modules: true,
  compatibilityDate: '2026-08-01',
  serviceBindings: { GUARD: doOutbound },
  script: `export default {
    async fetch(request, env) {
      const { hostname } = new URL(request.url);
      if (hostname !== 'outbound-guard.invalid' && /\\.(test|example|invalid|localhost)$/.test(hostname)) {
        throw new TypeError('nothing listens on ' + hostname);
      }
      return env.GUARD.fetch(request);
    },
  };`,
};
