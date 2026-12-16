/**
 * Capabilities the Ebda Store assistant never DOES, only points at (plan 4 SL-SCOPE-1, secrets rule, spec 6.9 gap 19): passwords, MFA secrets, passkey
 * ceremonies, card details, provider/model API keys, one-time tokens and OAuth sign-ins are never typed in chat. For these the tool is `show_me_where`
 * (a deep link to the secure screen) and the non-secret parts of the task are still done by other tools. Each entry names the secret that keeps it out of chat.
 */
// pq-allow(unused-export): imported by tests/unit/assistant-coverage.test.ts (the coverage guard); the assistant itself reaches these through show_me_where
export const DEEP_LINK_ONLY: Record<string, { secret: string }> = {
  'account.password': { secret: 'password' },
  'account.mfa': { secret: 'MFA secret and recovery codes' },
  'account.mfa-recovery-codes': {
    secret:
      'password plus a live authenticator code (step-up), and the new recovery codes are shown once and never repeated in chat',
  },
  'team.audit-log': {
    secret:
      'owner-only screen (the store owner check, super-admin override); the assistant also runs for staff, so it only points at it',
  },
  'account.passkeys': { secret: 'passkey ceremony' },
  'storefront.customer-order-cancel': {
    secret:
      "the shopper's own storefront action: ownership is proven by the customer's login on the storefront, the merchant assistant never acts as a shopper, it only points at the screen and explains the rules",
  },
  'marketing.lifecycle-emails-test-send': {
    secret:
      'owner-only action that mails the signed-in owner their own address (the owner check, super-admin override); the assistant also runs for staff, so it only points at the screen',
  },
  'account.login': { secret: 'password / one-time code' },
  'account.verify-email': { secret: 'one-time link or code' },
  'account.staff-accept-invite': { secret: 'invite token and new password' },
  'onboarding.signup': { secret: 'password / one-time code' },
  'billing.pay-card': { secret: 'card details' },
  'billing.addons': { secret: 'card details on the hosted checkout' },
  'billing.ai-topup': { secret: 'card details on the hosted checkout' },
  'tax.change-request': {
    secret:
      'the tax card / certificate FILE upload and a single-use confirm token (a document is never attached in chat)',
  },
  'payment.card-providers': { secret: 'provider API keys' },
  'payment.instapay-merchant': { secret: 'provider credentials' },
  'self.provider-self-activation': {
    secret:
      'provider API keys (the on switch runs a server-side connection test with the saved keys and a single-use, test-run-bound confirmation; chat cannot stand in for that screen)',
  },
  'account.devices': { secret: 'step-up (password / live code) before logging every device out' },
  'account.export-erase-close': {
    secret:
      'step-up (password / live code); the data file is a download and erasing or closing the account is irreversible',
  },
  'account.legal-notices': {
    secret:
      "legal assent: accepting a policy is the merchant's own click on the notice, never relayed through chat",
  },
  'account.sms-consent': {
    secret:
      "consent to be texted is given by the number's owner on the screen (one-time code to that phone)",
  },
  'chat.connect-number': {
    secret: "Meta sign-in (OAuth) and business verification for the merchant's own WhatsApp number",
  },
  'integrations.webhooks': {
    secret: 'the signing secret is shown once on the screen and must never be echoed in chat',
  },
  'integrations.agent-activity': {
    secret:
      "the owner's own signed-in click on an AI agent's request (approve, reject, undo): an assistant never approves what an AI asked for, so the screen is the human check; owner-only (super-admin override)",
  },
  'onboarding.create-store': {
    secret: 'runs before a store exists, so there is no store for the assistant to act in',
  },
  'order.export': {
    secret: 'bulk customer PII leaves as a file download on the screen, never inside a chat reply',
  },
  'orders.app-alerts': {
    secret: "needs the merchant's own phone / browser permission prompt (install and push)",
  },
  'product.3d': { secret: 'a 3D model FILE upload (a file is never attached in chat)' },
  'product.csv-import-export': {
    secret: 'a CSV / Excel FILE upload and download (a file is never attached in chat)',
  },
  'product.import-from-photos': {
    secret: 'photo / PDF FILE upload (a file is never attached in chat)',
  },
  'shipping.cod-reconciliation': {
    secret: 'the courier statement FILE upload (a file is never attached in chat)',
  },
  'store.typography': { secret: 'a custom font FILE upload (a file is never attached in chat)' },
  'storefront.testimonials-trust': {
    secret:
      'customer photos and badge image FILE uploads in the page builder (a file is never attached in chat)',
  },
  'onboarding.slug-claim': {
    secret:
      'proof-of-ownership evidence (document link) for a protected address; filed before a store exists, so it has no store for the assistant to act in',
  },
};

/** Capabilities another plan owns on this same engine, with who owns them. Not a hole: the owning plan registers the tools. */
// pq-allow(unused-export): imported by tests/unit/assistant-coverage.test.ts (the coverage guard)
export const OWNED_ELSEWHERE: Record<string, string> = {
  'builder.edit-page': 'page-builder-v2',
  'builder.publish-rollback': 'page-builder-v2',
  'builder.ai-patch': 'page-builder-v2',
  'ai.assistant-actions':
    'smart-layer engine (its own apply / undo / confirm / reject routes: it is the mechanism, not a task)',
};
