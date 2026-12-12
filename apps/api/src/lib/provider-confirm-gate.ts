import { getProviderEntry } from '@ebda/shared';
import { AppError } from '../middleware/error-handler';

/**
 * The legacy enable routes (`/toggle`, the carrier PUT) refuse a merchant turning a non-manual provider ON: a
 * checkout-visible switch needs the confirm step (`/activate/preview` then `/activate/confirm`). Turning OFF stays
 * free; manual providers (COD, InstaPay) need no activation; super_admin keeps the override.
 */
export function refuseUnconfirmedEnable(role: string | undefined, provider: string): void {
  const entry = getProviderEntry(provider);
  if (!entry || entry.manual || role === 'super_admin') return;
  throw new AppError(
    409,
    'CONFIRMATION_REQUIRED',
    'Turning a provider on needs a confirmation: POST /provider-activation/store/:storeId/:provider/activate/preview, then .../activate/confirm with the token and an Idempotency-Key'
  );
}

/** The super-admin override enabling a non-manual provider through a legacy route: it must leave an activation ledger row. */
export function adminEnableNeedsLedger(role: string | undefined, provider: string): boolean {
  const entry = getProviderEntry(provider);
  return role === 'super_admin' && Boolean(entry && !entry.manual);
}

/** A save or toggle that found the provider off since it was read: nothing turned it back on. The sentence is true for a blocked merchant too. */
export function providerTurnedOff(provider: string): AppError {
  return new AppError(
    409,
    'PROVIDER_TURNED_OFF',
    `${provider} مقفولة دلوقتي ومتشغّلتش تاني. لو إنت مقفلتهاش، كلّم الدعم. / ${provider} is off now and was not turned on again. If you did not turn it off, contact support.`
  );
}
