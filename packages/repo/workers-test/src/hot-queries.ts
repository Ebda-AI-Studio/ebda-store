/**
 * SCALE-31 F: the store reads that run on every shopper page and every admin list, in the shape the API asks them
 * (product.service listPublic / category order, order.service listWhere + list, cart.service). The test runs each through
 * the real query layer on a real Durable Object and asks SQLite how it would answer (EXPLAIN QUERY PLAN).
 */
type Lite = any;

export const HOT_SEED = [
  `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('hp1', 's1', 'One', 'one', 100, 1, 'active')`,
  `INSERT INTO categories (id, store_id, name, slug) VALUES ('hc1', 's1', 'Cat', 'cat')`,
  `INSERT INTO product_categories (product_id, category_id) VALUES ('hp1', 'hc1')`,
  `INSERT INTO customers (id, store_id, first_name, last_name) VALUES ('hcu', 's1', 'A', 'B')`,
  `INSERT INTO orders (id, store_id, order_number, customer_id, subtotal, total, shipping_address, billing_address) VALUES ('ho1', 's1', 'H-1', 'hcu', 1, 1, '{}', '{}')`,
  `INSERT INTO order_items (id, order_id, product_id, product_name, price, quantity, total) VALUES ('hoi1', 'ho1', 'hp1', 'One', 1, 1, 1)`,
  `INSERT INTO carts (id, store_id, session_id) VALUES ('hca', 's1', 'sess')`,
  `INSERT INTO cart_items (id, cart_id, product_id) VALUES ('hci', 'hca', 'hp1')`,
];

const live = { storeId: 's1', status: 'active', deletedAt: null, audience: 'public' };
const newest = [{ createdAt: 'desc' }, { id: 'desc' }];

export const HOT_QUERIES: Record<string, (db: Lite) => PromiseLike<unknown>> = {
  'shop: product list, newest first': db =>
    db.product.findMany({ where: live, orderBy: newest, take: 24, include: { images: true } }),
  'shop: product count': db => db.product.count({ where: live }),
  'shop: product list by price': db =>
    db.product.findMany({ where: live, orderBy: [{ price: 'asc' }, { id: 'desc' }], take: 24 }),
  'shop: product by slug': db =>
    db.product.findFirst({
      where: { storeId: 's1', slug: 'one', status: 'active', deletedAt: null },
      include: { images: true, variants: true },
    }),
  'shop: category order': db =>
    db.productCategory.findMany({ where: { categoryId: 'hc1' }, orderBy: [{ position: 'asc' }] }),
  'shop: categories': db =>
    db.category.findMany({ where: { storeId: 's1', deletedAt: null, isActive: true } }),
  'shop: cart by session': db =>
    db.cart.findFirst({
      where: { storeId: 's1', OR: [{ sessionId: 'sess' }] },
      include: { items: true },
    }),
  'admin: orders, newest first': db =>
    db.order.findMany({
      where: { storeId: 's1', deletedAt: null },
      orderBy: newest,
      take: 20,
      include: { items: true, payments: true },
    }),
  'admin: orders by status': db =>
    db.order.findMany({
      where: { storeId: 's1', deletedAt: null, status: 'pending' },
      orderBy: newest,
      take: 20,
    }),
  'admin: order count': db => db.order.count({ where: { storeId: 's1', deletedAt: null } }),
  'account: my orders': db =>
    db.order.findMany({
      where: { storeId: 's1', deletedAt: null, customerId: 'hcu' },
      orderBy: newest,
      take: 20,
    }),
  'admin: products, newest first': db =>
    db.product.findMany({
      where: { storeId: 's1', deletedAt: null },
      orderBy: [{ createdAt: 'desc' }],
      take: 20,
    }),
};
