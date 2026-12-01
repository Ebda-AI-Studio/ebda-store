-- Local-only fixtures for the tap-target guard (docs/plans/2026-12-01-storefront-tap-targets-leftovers.md).
-- A seeded showroom has no contact details and no curated cross-sell, so the guard never rendered the controls that only a
-- real merchant store has: the footer contact column (phone, e-mail, WhatsApp, address), the product page "Ask or share on
-- WhatsApp" button and the "Frequently bought together / Add all to cart" block. Same-database guard: seed-local-hosts.sh
-- refuses any DATABASE_URL that is not local before it gets here. Idempotent.
update stores
   set phone = '+201000000000',
       phone_ar = '+201000000000',
       whatsapp = '+201000000000',
       email = 'hello@example.test',
       address = '1 Example Street, Cairo',
       address_ar = '١ شارع المثال، القاهرة'
 where slug like 'storedemo%' and is_demo = true;

-- Every showroom product gets the two alphabetically first other products of its store (slug order: the same targets on every seed) as curated cross-sell (the merchant picks the PDP shows first).
insert into product_relations (id, store_id, source_product_id, target_product_id, type, position)
select gen_random_uuid()::text, src.store_id, src.id, tgt.id, 'cross_sell', tgt.rn - 1
  from products src
  join stores s on s.id = src.store_id and s.slug like 'storedemo%' and s.is_demo = true
  join lateral (
    select id, row_number() over (order by slug) as rn
      from products where store_id = src.store_id and id <> src.id
     order by slug limit 2
  ) tgt on true
on conflict (store_id, source_product_id, target_product_id, type) do nothing;
