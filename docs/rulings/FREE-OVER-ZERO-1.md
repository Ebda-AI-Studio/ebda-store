# FREE-OVER-ZERO-1

Ruling FREE-OVER-ZERO-1 (2026-12-08) - a "free over" amount is above 0, or there is none. A stored 0 or less gives nobody free
delivery. Free delivery is a delivery price of 0.

## Why

The shipping settings turned a typed -500 into 0, and "free over 0" made every delivery of that area free beside the price the
owner had set. A 0 from that fault cannot be told from a 0 typed on purpose.

## Decision

1. `freeOverAmount` / `reachesFreeOver` (`packages/shared/src/commerce/area-rate.ts`) are the one rule for the quote, the order
   engine, the chat, the assistant, the export and the settings screen. The cart and the shipping page of the shop already
   treated 0 as "none".
2. New writes of 0 or less are refused with a text that says what to do: the settings form, the API (area rates and zones), the
   assistant. In the file import it is an error of that row; the other rows are imported.
3. The settings screen names the open areas that are stored with such a 0 and the price customers pay there now. The next save
   removes the 0.

## Who writes delivery prices

| Writer                                       | Free delivery is written as       |
| -------------------------------------------- | --------------------------------- |
| Setup question, `setOneDeliveryPrice`        | price 0, no "free over"           |
| Settings: save, one-price card, apply to all | price 0; "free over" only above 0 |
| API for one area rate; assistant             | price 0; "free over" only above 0 |
| API for zones                                | price 0; "free over" only above 0 |
| File import                                  | price 0; "free over" only above 0 |
| Demo and test seeds in `scripts/`            | paid; "free over" 400.00 or none  |

The Shopify import brings products, collections and pages, no delivery prices: the owner answers the setup question. Looks and
templates write none, and there is no copy of a shop. `apps/api/workers-do/area-prices-save.test.ts` runs each product writer
and then asks the quote and the order engine.

## Cost if wrong

An owner who typed 0 there on purpose, beside a price, now charges that price until the delivery price is set to 0; the settings
screen says so. A file exported before this change with 0.00 in that column gives row errors on import.
