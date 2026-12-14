import {
  codSettingsSchema,
  fawrySettingsSchema,
  instapaySettingsBaseSchema,
  instapaySettingsSchema,
  kashierSettingsSchema,
} from '@ebda/shared';
import { storeWriter } from '../lib/repo-factory';
import { AppError } from '../middleware/error-handler';
import { providerTurnedOff } from '../lib/provider-confirm-gate';
import { assertEnableAllowed } from './payment-providers/provider-connection.service';
import { PaymentService } from './payment.service';

/**
 * Validate and normalise the NON-secret `settings` JSON of one provider config.
 * InstaPay needs a handle or a phone once it is enabled (a disabled draft may be
 * partial); COD takes an optional percentage. Anything else carries no settings.
 */
export function normalizeProviderSettings(
  provider: string,
  settings: Record<string, unknown> | undefined,
  isEnabled: boolean
): Record<string, unknown> {
  const raw = settings ?? {};
  if (provider === 'instapay') {
    // A cleared field (null, or only spaces) is an ABSENT field, never the text "" that the address pattern would call invalid.
    const present = Object.fromEntries(
      Object.entries(raw).filter(([, v]) => v !== null && !(typeof v === 'string' && !v.trim()))
    );
    const parsed = (isEnabled ? instapaySettingsSchema : instapaySettingsBaseSchema).safeParse(
      present
    );
    if (!parsed.success) {
      const paths = parsed.error.issues.map(i => String(i.path[0] ?? ''));
      // Plain sentences with their own codes: the admin shows the Arabic one; no field keys ("handle: Invalid").
      if (parsed.error.issues.some(i => i.code === 'custom')) {
        throw new AppError(
          422,
          'INSTAPAY_PAYEE_REQUIRED',
          'InstaPay needs an address or a mobile number to be paid to. Turn InstaPay off first if you want to clear them both.'
        );
      }
      if (paths.includes('handle')) {
        throw new AppError(
          422,
          'INSTAPAY_HANDLE_INVALID',
          'The InstaPay address looks wrong. Write it exactly as the InstaPay app shows it, like name@bank.'
        );
      }
      if (paths.includes('phone')) {
        throw new AppError(
          422,
          'INSTAPAY_PHONE_INVALID',
          'The mobile number should be an Egyptian mobile number, like 01012345678.'
        );
      }
      throw new AppError(
        422,
        'INVALID_PAYMENT_SETTINGS',
        parsed.error.issues.map(i => `${i.path.join('.') || 'settings'}: ${i.message}`).join('; ')
      );
    }
    return parsed.data;
  }
  if (provider === 'cod') {
    const parsed = codSettingsSchema.safeParse(raw);
    if (!parsed.success) {
      throw new AppError(422, 'INVALID_PAYMENT_SETTINGS', 'percentBps must be 0-5000');
    }
    return parsed.data;
  }
  // The Egyptian gateways: only their mode-independent, NON-secret settings live here. Paymob's
  // public key and integration ids differ between sandbox and live, so they are credential fields
  // of the catalog (encrypted blob, per mode) and Paymob keeps nothing in this column.
  if (provider === 'paymob') return {};
  const gatewaySchema =
    provider === 'kashier'
      ? kashierSettingsSchema
      : provider === 'fawry'
        ? fawrySettingsSchema
        : null;
  if (gatewaySchema) {
    const parsed = gatewaySchema.safeParse(raw);
    if (!parsed.success) {
      throw new AppError(
        422,
        'INVALID_PAYMENT_SETTINGS',
        parsed.error.issues.map(i => `${i.path.join('.') || 'settings'}: ${i.message}`).join('; ')
      );
    }
    return parsed.data;
  }
  return {};
}

/** The stored row fields the enable gate and the settings merge read. */
interface ExistingPaymentConfig {
  id: string;
  isEnabled: boolean;
  testMode: boolean;
  credentials: unknown;
  connectionTest: unknown;
  settings: unknown;
}

/**
 * The write half of `PUT /payment-settings/store/:storeId/:provider` (moved here unchanged so the assistant `cod_settings` tool and the route
 * share ONE writer): the enable gate on the RESULTING state (enabling, or switching the mode of an enabled gateway, needs a current Test
 * connection; manual providers like COD are not gated), the non-secret settings merge, the default-flag swap and the row update as one atomic
 * unit, then the provider cache is cleared. `updateData` carries the already-prepared columns (the route encrypts credentials into it first;
 * the assistant never passes any). Returns the updated row.
 */
export async function applyStorePaymentConfigUpdate(
  storeId: string,
  provider: string,
  existing: ExistingPaymentConfig,
  data: PaymentConfigData,
  updateData: Record<string, unknown>
) {
  // The block rule lives at the OFF -> ON write: a provider an admin turned off stays off until an admin unblocks it.
  // A save of an already-on provider, turning off, and manual providers (COD, InstaPay) never read the ledger.
  if (data.isEnabled === true && !existing.isEnabled) {
    const { enableWithBlockCheck } = await import('./provider-activation.service.js');
    return enableWithBlockCheck(
      storeId,
      provider,
      () => writePaymentConfigUpdate(storeId, provider, existing, data, updateData),
      () => forcePaymentOff(storeId, provider)
    );
  }
  if (data.isEnabled !== true) {
    return writePaymentConfigUpdate(storeId, provider, existing, data, updateData);
  }
  // The row was read as already ON, so this is a settings save, never an enable: the switch is left OUT of the write (a save can
  // only ever set it through the guarded path above). If an admin turned the provider off since the read, the other settings are
  // still saved, the provider stays off, and the caller is told plainly instead of the save quietly turning it back on.
  const rest = { ...data };
  delete rest.isEnabled;
  const rowData = { ...updateData };
  delete rowData.isEnabled;
  const config = await writePaymentConfigUpdate(storeId, provider, existing, rest, rowData);
  if (!(config as { isEnabled?: boolean }).isEnabled) throw providerTurnedOff(provider);
  return config;
}

type PaymentConfigData = {
  isEnabled?: boolean;
  testMode?: boolean;
  isDefault?: boolean;
  settings?: Record<string, unknown>;
};

/** Switch a payment provider off with one unconditional write (the compensation of a refused enable). */
export async function forcePaymentOff(storeId: string, provider: string): Promise<void> {
  await (
    await storeWriter(storeId)
  ).paymentConfig.updateMany({ where: { storeId, provider }, data: { isEnabled: false } });
  PaymentService.clearCache(storeId);
}

async function writePaymentConfigUpdate(
  storeId: string,
  provider: string,
  existing: ExistingPaymentConfig,
  data: PaymentConfigData,
  updateData: Record<string, unknown>
) {
  // The enable gate on the RESULTING state: enabling, or switching the mode of an enabled
  // gateway (the other mode's credentials were never tested), needs a current test.
  const resultingEnabled = data.isEnabled ?? existing.isEnabled;
  if (resultingEnabled) {
    assertEnableAllowed({
      provider,
      testMode: data.testMode ?? existing.testMode,
      isEnabled: true,
      credentials: existing.credentials,
      connectionTest: existing.connectionTest,
    } as Parameters<typeof assertEnableAllowed>[0]);
  }

  if (data.settings !== undefined || data.isEnabled !== undefined) {
    // The incoming settings overlay the stored ones. A key sent as null or blank is a REQUEST TO CLEAR it (InstaPay payee, notes):
    // overlaying it onto the stored value used to make the save a silent no-op ("Saved" and the old value came back).
    // normalizeProviderSettings drops cleared keys and refuses an enabled InstaPay left with no way to be paid.
    updateData.settings = normalizeProviderSettings(
      provider,
      {
        ...((existing.settings as Record<string, unknown> | null) ?? {}),
        ...(data.settings ?? {}),
      },
      data.isEnabled ?? existing.isEnabled
    );
  }

  // Unsetting the other default and updating this row are ONE atomic unit (see the create route).
  const w = await storeWriter(storeId);
  const [, config] = await w.$transaction([
    w.paymentConfig.updateMany({
      where: data.isDefault
        ? { storeId, isDefault: true, id: { not: existing.id } }
        : { storeId, id: { in: [] } },
      data: { isDefault: false },
    }),
    w.paymentConfig.update({ where: { id: existing.id, storeId }, data: updateData }),
  ]);

  // Clear provider cache for this store
  PaymentService.clearCache(storeId);
  return config;
}
