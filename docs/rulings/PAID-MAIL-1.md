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
