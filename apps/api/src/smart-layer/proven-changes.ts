/**
 * The ONE list that decides which changes the assistant may make. Default = off: a change tool that is not here is not offered to the model, cannot make a card and
 * cannot be confirmed (adapter.ts builds its tools from this list). It stays in the code so that a change it already made can still be undone (`undoing`).
 * Two tests fail for a listed tool that does not earn its place:
 *   - workers-do/assistant-card-shows-every-value.test.ts: every value it writes can be read on its card;
 *   - tests/unit/assistant-proven-changes.test.ts: it asks for at least what the admin route of the same change asks for.
 */
// pq-allow(unused-export): imported by tests/unit/assistant-proven-changes.test.ts and workers-do/assistant-card-shows-every-value.test.ts
export const PROVEN_CHANGES: ReadonlySet<string> = new Set<string>([
  // products, options and stock
  'product_create',
  'product_update_fields',
  'product_set_status',
  'products_bulk_update',
  'product_set_categories',
  'product_set_tags',
  'product_add_faq',
  'variant_update',
  'inventory_adjust',
  'inventory_set_threshold',
  // discounts
  'coupon_create',
  'coupon_update',
  'coupon_toggle',
  'promotion_create',
  'promotion_toggle',
  // shipping prices
  'shipping_rate_set',
  // branches with their opening hours, blog drafts
  'location_add',
  'location_update',
  'blog_post_draft',
]);

/** Off whatever the card test says: money that leaves, a customer's data erased, or a message a customer receives. Taking one off this list is a decision, not a test result. */
// pq-allow(unused-export): imported by workers-do/assistant-card-shows-every-value.test.ts
export const HELD_BACK: Readonly<Record<string, string>> = {
  order_refund: 'money out',
  return_complete_refund: 'money out',
  affiliate_payout: 'money out',
  wallet_adjust: 'store credit',
  loyalty_award_points: 'points are store credit',
  customer_erase: 'erases a customer',
  order_set_status: 'the customer is notified and it cannot be undone',
  order_cancel: 'the customer is notified and it cannot be undone',
  order_invoice_email: 'message to a customer',
  campaign_send: 'message to customers',
  campaign_send_draft: 'message to customers',
  newsletter_broadcast: 'message to customers',
  push_broadcast: 'message to customers',
};

export const isProven = (name: string): boolean => PROVEN_CHANGES.has(name) && !(name in HELD_BACK);
