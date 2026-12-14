# Lifecycle emails (self-serve onboarding)

Source: growth strategy 2026-10-22, section 3.4. Rulings: LIFE-1..5 in `docs/RULINGS.md`.

| Kind               | When                  | Skipped when                            | CTA                          |
| ------------------ | --------------------- | --------------------------------------- | ---------------------------- |
| `add_products`     | store opened + 1 day  | a product exists                        | products                     |
| `payment_shipping` | + 3 days              | payment AND shipping both set           | payment settings             |
| `test_order`       | + 5 days              | any order exists, or orders are closed  | storefront                   |
| `share_link`       | + 7 days              | orders are closed (the plan ended)      | storefront link              |
| `trial_recap`      | trial end - 4 days    | not trialing, or a receipt waits        | billing (closed store: home) |
| `first_order`      | `order/created`, once | no order, or the owner's own test order | that order                   |

- Setup emails: every way to open a closed store (go-live and the three super admin writes) emits `store/went-live` through `announceOpening` (`store-opening.ts`; `tests/unit/store-opening-writers.test.ts` lists the writers). One run (`lifecycle-emails`) sleeps with `step.sleepUntil` to each due time and re-reads the real state (`SetupGuideService`) before sending. A store without a signup trial gets them too. The end of a suspension starts nothing.
- `trial_recap`: the last step of `billing-renewal-daily` sends it to every store whose trial ends in 3 to 4 days, also one that was never opened (it then says that the store is still closed). Not to a suspended store or a child store. Not while an InstaPay receipt waits for our check (nothing is recorded). A failure is logged and never stops a renewal.
- Platform switch: `GET|PUT /admin/owner-mails` (`{ enabled }`, super admin, audit `owner_mails.updated`), stored as `system_settings` key `lifecycle.owner_mails`. Off: each mail that falls due is recorded `skipped: series_off`. Not readable: nothing is sent, the job asks again later (Ruling LIFE-2).
- `first_order`: every store, also one made by a super admin, once, to a confirmed owner address. Only an order of the last 24 hours that a shopper placed (`orderNoNews`): not an old cash order that is paid now, not one the shop typed in. The owner's own order does not count, and an order after another order is never called the first.
- Payment reminders of a trial (`billing_reminders` d7, d3, d1) are account mail, not part of this series. They print `trialEndText` for the way to pay that was chosen; without one they ask to choose and name no card and no amount. A trial that has ended gets no reminder: the same run sends the mail about the overdue payment or the stopped orders, unless an InstaPay receipt keeps the store open; then no mail comes until we answer.
- Dates: a setup email due less than two days from `trial_recap` moves to two days after it, and the later ones move along.
- Idempotency + log: `store_lifecycle_emails` (UNIQUE store + kind, strict RLS). `sent | skipped (reason) | failed`. Viewer: admin `/stores/[id]/lifecycle-emails` (Marketing hub). Owner-only (Ahmad 2026-11-15): `GET /stores/:storeId/lifecycle-emails` is `authorize('store_admin','super_admin')` (staff get 403), the hub tab is `ownerOnly`, the search registry entry is `owner`, and the assistant tool `lifecycle_emails_overview` is `store_admin` only.
- Consent: signed one-click unsubscribe, `GET|POST /api/v1/public/lifecycle-emails/unsubscribe?token=` (GET only confirms). Stored as a `kind = optout` row. Every lifecycle email also carries RFC 8058 `List-Unsubscribe` / `List-Unsubscribe-Post: List-Unsubscribe=One-Click` headers (Ruling LIFE-6). Order, billing and security emails are unaffected.
- Sender: `EmailService.sendLifecycleEmail` (platform sender, Ebda night/gold shell, durable email queue). Refuses to send without an unsubscribe URL.
- Referral attribution: the storefront "Powered by Ebda" badge links to the marketing site with `utm_source=ebda_store_badge&utm_medium=referral&utm_campaign=powered_by&utm_content=<store host>`; the first-order email uses `utm_source=merchant_email`. Super-admin dashboard (`GET /admin/dashboard` -> `referrals`) shows signups per source (consented first touch only, so a floor).
- Not built: strategy email 6 ("day 13, no card"); the d1/d0 billing reminders already cover it (Ruling LIFE-1).
