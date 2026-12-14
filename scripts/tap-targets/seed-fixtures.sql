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

-- `bundles` is in no plan baseline (super-admin override only), so the pages 404 without this row.
insert into store_features (id, store_id, feature_key, enabled, enabled_at, updated_at)
select gen_random_uuid()::text, s.id, 'bundles', true, now(), now()
  from stores s where s.slug like 'storedemo%' and s.is_demo = true
on conflict (store_id, feature_key) do update set enabled = true, updated_at = now();

-- `affiliate` is not in the showroom's plan: without this row /affiliate has no form for shop-forms-ready.e2e.ts to check.
insert into store_features (id, store_id, feature_key, enabled, enabled_at, updated_at)
select gen_random_uuid()::text, s.id, 'affiliate', true, now(), now()
  from stores s where s.slug = 'storedemo' and s.is_demo = true
on conflict (store_id, feature_key) do update set enabled = true, updated_at = now();

-- One active bundle per showroom (the two alphabetically first products, 10% off), so the guard walks /bundles, the bundle
-- detail page and a cart that holds a bundle (BundleLine remove button, bundle card Add to Cart). Fixed slug 'tap-bundle'.
insert into bundles (id, store_id, name, name_ar, slug, description, description_ar, pricing_type, pricing_value, is_active, updated_at)
select gen_random_uuid()::text, s.id, 'Tap bundle', 'باقة الاختبار', 'tap-bundle',
       'Two products together', 'منتجان معاً', 'percentage', 1000, true, now()
  from stores s
 where s.slug like 'storedemo%' and s.is_demo = true
on conflict (store_id, slug) do nothing;

delete from bundle_items where bundle_id in (select id from bundles where slug = 'tap-bundle');
insert into bundle_items (id, bundle_id, product_id, variant_id, quantity)
select gen_random_uuid()::text, b.id, p.id, null, 1
  from bundles b
  join lateral (
    select pr.id from products pr
     where pr.store_id = b.store_id and pr.status = 'active' and pr.audience is distinct from 'wholesale_only'
       and (pr.inventory > 0 or not pr.track_inventory)
       and not exists (select 1 from product_variants v where v.product_id = pr.id)
     order by pr.slug limit 2
  ) p on true
 where b.slug = 'tap-bundle'
on conflict do nothing;
