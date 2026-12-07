# PAID-MAIL-1

> Section: order status fan-out (2026-12-07, branch `fix/paid-mail-only-when-paid`)

**Ruling PAID-MAIL-1 — the "payment received" email goes out only when the money was taken, for guests and registered
customers alike (controller ruling 2026-12-07; Ahmad may overturn; amends SUSPEND-OUT-1b).** At Confirmed, the
`order/status-changed` fan-out sent `sendPaymentSuccess` to a registered customer of an active store whatever the payment
status, so an unpaid cash-on-delivery customer read "we've successfully processed your payment". That is false. The mail now
goes out only when `Order.paymentStatus` is `paid` or `isPaidForReceipt` accepts the status (completed, partially_refunded,
disputed), on an active or a suspended store. What an unpaid customer gets at Confirmed instead: nothing from the fan-out
(the order confirmation was sent when the order was placed; shipped has its own mail). Proposal, not built: if a "your order
is confirmed" notice at Confirmed is wanted for cash-on-delivery, it needs its own text. Cost if wrong: one informative email
fewer at Confirmed.

**The same sentence in the other channels (checked 2026-12-07).** SMS and push: the `payment_success` event has templates but no
sender, so nothing goes out. WhatsApp (Ebda Chat events): no "paid" event. Invoice and receipt: "paid" is read from
`Order.paymentStatus`. Thank-you page after checkout: it said "Your payment is confirmed" also while the payment was still being
checked, and when opened without an order. It now says so only after the provider answered "paid".
