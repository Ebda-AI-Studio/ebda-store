# A checkout sent again with other details

Ruling P07-1 (b): one checkout key makes one order. The same key with the same request returns that order; with a changed request it is
refused. On a Durable Object store the second half was missing.

## When a shopper meets it

The order is saved, but its answer never reaches the page (45 s timeout, dropped connection, unreadable answer). The page stays open and
keeps its key. The shopper changes the address or the payment method and presses the button again. The first order emptied the cart, so
the server found the order by its key and returned it without comparing anything: the page showed a success for the old details.

| Case                                                                                    | Key  | Before                        | After                                                     |
| --------------------------------------------------------------------------------------- | ---- | ----------------------------- | --------------------------------------------------------- |
| Same details again (network retry, resend after 401 or 403)                             | same | the same order                | the same order                                            |
| Two submits at the same moment                                                          | same | one order                     | one order                                                 |
| Another address, phone, payment method, coupon, note or delivery slot                   | same | "success" for the old details | refused; the first order is named                         |
| Only spaces, Arabic digits, phone spelling, page language or the total on screen differ | same | the same order                | the same order                                            |
| Another customer (signed in or out in between)                                          | same | the first customer's order    | refused, nothing said about the order                     |
| Reload or second tab after a lost answer                                                | new  | "your cart is empty"          | unchanged                                                 |
| An order from before this change (no fingerprint)                                       | same | the first order               | its own address, customer and payment method are compared |

## How

- `checkoutIntentText` (shared) turns the request into one normalised text; the API makes a keyed fingerprint of it (HMAC, its own derived
  key) and the engine stores it in `orders.checkout_request_hash`. The column exists since the first store migration: no migration here.
- `checkoutReplayVerdict` (shared) is the one comparison, used by the order service (empty cart) and by the store engine (cart with lines).
  The engine also compares the lines, as before.
- The total is left out, as P07-1 says: it is a guard, and it moves by itself once the cart is empty, so a plain retry would be refused.
- The refusal carries the order number to its own customer only. The log line carries the order id and the reason. The fingerprint is
  removed from customer answers, and erased with the address when a shopper is erased or an old order is anonymised.

## What the shopper can do next

The page keeps the key and remembers, in memory, what it sent without getting an answer. Above the button it spells out that address,
payment method and note, because this is where the shopper thought they had changed them. The details and the button are only there for
the shopper who sent them: not after another sign-in or a sign-out, and never when the server says that the customer differs. "Finish the first order" sends that again: the
server returns the first order and its payment step runs as usual. Without that step the order would stay unpaid and be cancelled after two
days. Beside the button: the shop's WhatsApp, phone or email (or its contact page), and "See my orders" when signed in. A signed-in shopper
can cancel a cash on delivery order from there once it is finished.

## Limits

- For an order without a fingerprint, cash on delivery and InstaPay cannot be told apart: the order keeps only that it was one of the two.
  It is treated as unchanged. Only a page left open across the deploy can meet this.
- If the order was placed but the answer of the PAYMENT step is lost, the page has already dropped the key; a second press says the cart is
  empty. That was so before and is not changed here.
- Changing the encryption key changes the fingerprints: a retry across that moment is refused and names the order.
- The points to send are worked out from the balance on the page. If the balance is refreshed after a lost answer, a plain retry with points
  counts as changed. The shopper can still finish the first order.
