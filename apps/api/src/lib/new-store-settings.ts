/**
 * The first settings of a NEW shop, whoever creates it (sign-up, the super admin, `POST /stores`): "Email me every new order" is
 * on unless the creator said no. Every product path that writes a new store row passes through here
 * (tests/unit/new-store-order-mail.test.ts lists them). Existing shops and our seeded demo shops have no key = off.
 */
export function newStoreSettings(settings: Record<string, unknown>): Record<string, unknown> {
  return { ...settings, emailMeNewOrders: settings.emailMeNewOrders !== false };
}
