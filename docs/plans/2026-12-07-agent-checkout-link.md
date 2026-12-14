# Agent checkout link (AGENT-CHECKOUT-LINK-1)

Four lines: **must work** a shopper's AI assistant, with no store key, names products and gets a link; the shopper opens it, sees the total with delivery, picks cash or InstaPay and confirms. **Flows** MCP `create_checkout_link`, open `/cart/from-wa?t=`, normal cart, normal checkout. **Must NOT change** keyed `add_to_cart` / `place_order`, the Ebda Chat link, the web Worker size. **Done** two-store test fails when the store scope is removed, link opens add-only, nothing held.

## Design

- New keyless MCP tool `create_checkout_link` (`items`: 1 to 20 lines of product, optional variant, quantity 1 to 99).
- Stateless signed token (`apps/api/src/lib/agent-checkout/token.ts`): HMAC-SHA256, own domain label, 6 hour expiry, carries one store id plus ids and quantities. No price, name, phone, note or buyer key. No row is written when a link is made, and no stock is held.
- The link points at the page that already exists, `/cart/from-wa?t=` (Ebda Chat uses it). The API route tries the assistant token first, then the Chat token. **Zero new web Worker code**: no new page, middleware or client bytes (only the tool name in `llms.txt` and one skill entry).
- Open = add-only: lines go into the shopper's own session cart; a line already there is left alone; nothing is replaced or removed; a replay adds nothing; a line that cannot be bought now is counted and the rest still land. The shopper then lands on the normal cart and checkout, where the server prices everything (integer piasters) and adds delivery.
- Link host: the store's custom domain, else `<slug>` storefront host (`storefrontOrigin`).
- Limits: 20 links per caller per hour and 300 per store per hour (Redis fixed window; refuses on a limiter error), on top of the MCP `publicLimiter`.

## Defaults taken (Ahmad can change)

- Link life 6 hours. Personalisation notes are NOT carried (they are personal text); the shopper adds them in the cart.
- The tool returns NO price or subtotal (the price-read guard keeps price reads to the resolver; the agent quotes from `get_product`); delivery and the real total appear at checkout.
- The link is not single-use (opening twice is harmless and idempotent).
- The tool is in `MCP_READ_TOOLS` (it writes nothing).

## Not proven

Live on a real store (needs the merged deploy and an MCP client); real shopper phone flow.
