import type { Request } from 'express';
import { cfBindings } from '../cf/bindings';
import { identitySurface, type ErasureEnv, type IdentityPort } from '../cf/erasure';
import { ownedStoreIds } from '../lib/definer';
import { auditLog } from '../middleware/security';
import { AppError } from '../middleware/error-handler';
import { sendAlert } from './alerts.service';
import { erasureEnabled } from '../cf/erasure';
import type { ClosureDeps } from './account-closure.service';
import type { OwnedStore } from './account-closure-stores';
import { productionDeletionDeps } from './store-deletion.wiring';

/** S3: the live state of the PDPL erasure flag, for the deep health check (it was invisible: unset everywhere). */
export function erasureFlagState(): 'enabled' | 'disabled' {
  const b = cfBindings() as ErasureEnv | undefined;
  return erasureEnabled({
    PDPL_CF_ERASURE_ENABLED: b?.PDPL_CF_ERASURE_ENABLED ?? process.env.PDPL_CF_ERASURE_ENABLED,
  })
    ? 'enabled'
    : 'disabled';
}

/**
 * The production wiring of the closure trigger. Only the login is erased here: no store surface is wired on purpose, because a
 * store goes only through its own deletion (Ruling ACCOUNT-CLOSE-2; `storeErasureDeps` runs every store surface there). A
 * missing identity binding makes the request fail loud (503) rather than report an erasure that did not happen.
 */
export function closureDeps(req: Request): ClosureDeps {
  const b = cfBindings() as (ErasureEnv & Record<string, unknown>) | undefined;
  const env: ErasureEnv = b ?? {};
  const need = <T>(v: T | undefined, name: string): T => {
    if (v === undefined || v === null)
      throw new AppError(503, 'ERASURE_BINDING_MISSING', `${name} is not bound`);
    return v;
  };
  return {
    env,
    ownedStoreIds,
    async describeStores(storeIds) {
      const deletion = productionDeletionDeps();
      const stores: OwnedStore[] = [];
      for (const id of storeIds) {
        const s = await deletion.loadStore(id);
        stores.push({
          id,
          name: s?.name ?? null,
          heldByPlatform: s?.heldByPlatform ?? false,
          deletionRequest: s?.deletionRequest ?? null,
        });
      }
      return stores;
    },
    loginSurfaces: () => [
      identitySurface(need(b?.ACCOUNTS as unknown as IdentityPort | undefined, 'ACCOUNTS')),
    ],
    alert: (title, body) =>
      sendAlert({ level: 'p1', scope: 'platform', source: 'account.closure', title, body }),
    recordRequest: async (userId, requestId, stores) => {
      await auditLog({
        action: 'account.closure.requested',
        userId,
        resourceType: 'user',
        resourceId: userId,
        details: { requestId, stores },
        ip: req.ip,
        userAgent: req.headers['user-agent'],
      });
    },
  };
}
