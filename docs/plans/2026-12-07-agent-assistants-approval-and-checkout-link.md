# Assistants: merchant approval inside Ebda, shopper checkout link

Rulings AGENT-MERCHANT-RULE-1 and AGENT-CHECKOUT-LINK-1; standard: ebda-foundation docs/standard/ai-agents.md. Part 1 (labels, annotations, units) is PR 1336.

## PR 2: the merchant's assistant

- Tiers. Reads stay instant. Everyday reversible writes (product text, stock, order status, small price change) run at once and are journaled in the store's own journal (the one the in-product assistant already writes to), so the 24-hour undo is reused, not rebuilt. Large price drop, large coupon, delete, cancel and refund do not run: the tool creates a pending request and answers "waiting for your approval in Ebda"; a read tool returns the outcome later.
- Approval is a signed-in action in the admin (merchant session, step-up as for other money actions). The confirm token stays only as an accident guard and never counts as approval. The pending request is bound to key, user, tool and a hash of the arguments, expires, and is single use.
- Thresholds are per-store settings with safe defaults (price drop percent, coupon percent and fixed amount, window). A rolling window per product adds up several small cuts, enforced on the server in the same layer as the tool, so splitting a change into steps does not avoid it.
- Admin screen in Arabic and English (new keys in both locale files, registered in settings search): pending requests with approve and reject, recent changes with undo, and who and which key made each one. Help article and skills updated to what the code does.
- Tests on workerd with a Durable Object store: a risky call without approval changes nothing; approval applies once and a replay adds none; undo restores; many small cuts become a request; a second store cannot see or approve the first store's requests. A mutation per protection.
- Risk to name: undo restores the record, not sales made meanwhile, so a price drop that can lose money is treated as risky even though it is reversible.

## PR 3: the shopper's assistant

- Without a key: add to cart returns a cart and a checkout link on the store's own host. The shopper opens it, sees items, delivery and total, picks cash or InstaPay and confirms through the normal checkout; no order is placed by an assistant.
- Anonymous carts hold no stock, expire, and are limited per caller and per store; a cart id is unguessable and only resolves inside its own store.
- The keyed order tool stays for partners. New quote tool: items, delivery and total for a city, computed by the same code checkout uses. get_store_info then also says whether keyless checkout and keyed ordering are available.
- No change to payment, refund or order rules. Tenant scope from the URL or key only. Same two-store and mutation tests.

## Open choices (defaults taken unless the controller says otherwise)

- Defaults: price drop over 20 percent, coupon over 30 percent or a fixed coupon over 500 pounds, 24-hour rolling window for the sum.
- Anonymous cart lifetime 24 hours, 30 new carts per caller per hour and 500 per store per day.
