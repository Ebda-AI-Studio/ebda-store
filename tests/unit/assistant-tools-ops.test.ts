/** Ops assistant tools (plan 4 E2): refund, InstaPay review, customer block/erase, backorders, warehouses, POs, shipping, gold rates, wholesale, CI, two reads. */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  ToolForbidden,
  checkAdapterContract,
  effectivePolicy,
  type SmartLayerAdapter,
  type TurnCtx,
  type ToolSpec,
} from '@ebda/shared/smart-layer';

const m = vi.hoisted(() => ({
  featureEnabled: vi.fn(),
  insertAuditLog: vi.fn(),
  auditLog: vi.fn(),
  lookup: vi.fn(),
  refund: vi.fn(),
  order: {} as Record<string, unknown>,
  receipts: [] as unknown[],
  ip: { confirm: vi.fn(), rejectReceipt: vi.fn() },
  assertCustomer: vi.fn(),
  customer: { firstName: 'Mona', lastName: 'A', status: 'active', deletedAt: null } as Record<
    string,
    unknown
  >,
  auth: { setCustomerStatus: vi.fn(), eraseAccount: vi.fn() },
  backorders: [] as unknown[],
  cancelBackorder: vi.fn(),
  wh: {
    getWarehouse: vi.fn(),
    updateWarehouse: vi.fn(),
    createWarehouse: vi.fn(),
    listWarehouses: vi.fn(),
    getProductStock: vi.fn(),
    adjustStock: vi.fn(),
  },
  getSupplier: vi.fn(),
  listSuppliers: vi.fn(),
  createSupplier: vi.fn(),
  po: { get: vi.fn(), create: vi.fn(), cancel: vi.fn(), receive: vi.fn() },
  ship: { get: vi.fn(), create: vi.fn(), cancel: vi.fn() },
  gold: { getState: vi.fn(), applyRates: vi.fn() },
  dbRows: { app: null as unknown, group: { name: 'Wholesale' }, store: { ciSharing: false } },
  wholesale: { approve: vi.fn(), reject: vi.fn(), revoke: vi.fn() },
  setFeature: vi.fn(),
  setCiSharing: vi.fn(),
  orders: [] as unknown[],
  adj: { create: vi.fn(), post: vi.fn() },
  count: { open: vi.fn(), line: vi.fn(), close: vi.fn(), reconcile: vi.fn() },
  eta: { list: vi.fn(), retry: vi.fn() },
  invoice: { recipient: vi.fn(), queue: vi.fn() },
  product: { inventory: 10, costPrice: 500, variants: [] as unknown[] },
}));
vi.mock(
  '../../apps/api/src/smart-layer/identity-reads',
  () => import('../helpers/assistant-identity-reads')
);
vi.mock('@api/lib/logger', () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock('@api/lib/definer', () => ({ insertAuditLog: m.insertAuditLog }));
vi.mock('@api/middleware/security', async () => ({
  ...(await import('../../apps/api/src/middleware/__tests__/open-limiters')).openLimiters,
  auditLog: m.auditLog,
}));
vi.mock('@api/services/feature.service', () => ({
  featureService: { isFeatureEnabled: m.featureEnabled, setFeature: m.setFeature },
}));
vi.mock('@api/lib/store-scoped-read', () => ({
  readInStoreContext: async (_s: string, fn: () => unknown) => fn(),
  runInStoreTenantContext: async (_s: string, fn: () => unknown) => fn(),
}));
vi.mock('@ebda/database', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  withStore: async (_s: string, fn: (tx: unknown) => unknown) =>
    fn({ user: { findFirst: async () => m.customer } }),
}));
vi.mock('@api/lib/repo-factory', () => ({
  storeDb: async () => ({
    order: { count: async () => m.orders.length, findMany: async () => m.orders },
    payment: { findMany: async () => [] },
    paymentEvent: { findMany: async () => [] },
    wholesaleApplication: { findFirst: async () => m.dbRows.app },
    customerGroup: { findFirst: async () => m.dbRows.group },
    store: { findFirst: async () => m.dbRows.store },
  }),
}));
vi.mock('@api/lib/after-tenant-commit', () => ({
  deferAfterTenantCommit: async (_n: string, fn: () => unknown) => fn(),
}));
vi.mock('@api/lib/public-cache', () => ({
  invalidateCustomersCache: vi.fn(async () => undefined),
}));
vi.mock('@api/lib/customer-directory', () => ({ customerRow: async () => undefined }));
vi.mock('@api/lib/store-customer', () => ({
  assertStoreCustomer: m.assertCustomer,
  storeCustomerWhere: () => ({}),
}));
vi.mock('@api/services/auth.service', () => ({ AuthService: m.auth }));
vi.mock('@api/services/order.service', () => ({
  OrderService: { getById: async () => m.order },
}));
vi.mock('@api/services/product.service', () => ({
  ProductService: {
    getById: async (_s: string, id: string) => ({
      id,
      name: 'Ring',
      inventory: m.product.inventory,
      costPrice: m.product.costPrice,
      variants: m.product.variants,
    }),
  },
}));
vi.mock('@api/services/accounting/stock-adjustment.service', () => ({
  createAdjustment: m.adj.create,
  postAdjustment: m.adj.post,
}));
vi.mock('@api/services/barcode-scan.service', () => ({
  openCountSession: m.count.open,
  submitCountLine: m.count.line,
  closeCountSession: m.count.close,
  reconcileCountSession: m.count.reconcile,
}));
vi.mock('@api/services/eta-receipt.service', () => ({
  EtaReceiptService: { listForOrder: m.eta.list, retry: m.eta.retry },
}));
vi.mock('@api/services/order-invoice-email.service', () => ({
  invoiceRecipient: m.invoice.recipient,
  queueInvoiceEmail: m.invoice.queue,
}));
vi.mock('@api/services/warehouse.service', () => ({ WarehouseService: m.wh }));
vi.mock('@api/services/gold-rate/gold-rate.service', () => ({ GoldRateService: m.gold }));
vi.mock('@api/services/ci-hints.service', () => ({ setCiSharing: m.setCiSharing }));
vi.mock('@api/services/shipping-carrier.service', () => ({
  shippingCarrierService: {
    getPublicCarrierConfigs: async () => [{ carrier: 'bosta', enabled: true, isDefault: true }],
    getShipmentForOrder: m.ship.get,
    createShipmentForOrder: m.ship.create,
    cancelShipment: m.ship.cancel,
  },
}));
vi.mock('@api/services/wholesale-application.service', () => ({
  WholesaleApplicationService: m.wholesale,
}));
vi.mock('@api/services/accounting/backorder.service', () => ({
  listOpenBackorders: async () => m.backorders,
  cancelBackorder: m.cancelBackorder,
}));
vi.mock('@api/services/accounting/supplier.service', () => ({
  createSupplier: m.createSupplier,
  getSupplier: m.getSupplier,
  listSuppliers: m.listSuppliers,
}));
vi.mock('@api/services/accounting/purchase-order.service', () => ({
  getPurchaseOrder: m.po.get,
  createPurchaseOrder: m.po.create,
  cancelPurchaseOrder: m.po.cancel,
  receivePurchaseOrder: m.po.receive,
}));
vi.mock('@api/services/payment-providers/instapay.service', () => ({ InstapayService: m.ip }));
vi.mock('@api/services/payment-providers/instapay-receipt.service', () => ({
  InstapayReceiptService: { listForOrder: async () => m.receipts },
}));
vi.mock('@api/services/order-provider-refund.service', () => ({
  lookupRefundTarget: m.lookup,
  refundThroughProvider: m.refund,
}));

import { opsTools } from '@api/smart-layer/tools/ops.tools';
import { applyThenUndo, roundTripCtx } from './helpers/undo-roundtrip';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ctx = (role = 'store_admin'): TurnCtx => ({
  product: 'store',
  storeId: 'S1',
  userId: 'u1',
  role,
  locale: 'ar',
  now: 1_800_000_000_000,
  conversationId: 'c1',
  authTime: Math.floor(Date.now() / 1000), // TEN-4: a fresh sign-in (step-up tools refuse a stale or missing one)
  releaseId: 'r',
});
const tool = (n: string): ToolSpec => opsTools().find(t => t.name === n)!;
const parse = (n: string, a: unknown) => tool(n).args.parse(a) as never;

const refundOk = (o: Record<string, unknown> = {}) => ({
  kind: 'ok',
  order: { id: 'O1', orderNumber: 'ORD-1', paymentStatus: 'paid' },
  payment: { transactionId: 'tx1', provider: 'paymob', amount: 10000, refundedAmount: 2500, ...o },
});

beforeEach(() => {
  vi.clearAllMocks();
  m.featureEnabled.mockResolvedValue(true);
  m.insertAuditLog.mockResolvedValue(undefined);
  m.auditLog.mockResolvedValue(undefined);
  m.lookup.mockResolvedValue(refundOk());
  m.refund.mockResolvedValue({ refundId: 'rf1', amount: 7500, status: 'completed' });
  m.order = {
    id: 'O1',
    orderNumber: 'ORD-1',
    status: 'awaiting_payment_confirmation',
    total: 5000,
    walletAmount: 1000,
    updatedAt: '2026-11-14T10:00:00.000Z',
    shippingAddress: { city: 'Cairo', address1: 'Tahrir' },
  };
  m.receipts = [
    {
      id: 'RC1',
      status: 'submitted',
      flags: ['duplicate_reference'],
      fields: { amountMinor: 4000, payerName: 'X', reference: '123' },
    },
  ];
  m.ip.confirm.mockResolvedValue({ changed: true, orderId: 'O1', status: 'confirmed' });
  m.assertCustomer.mockResolvedValue(undefined);
  m.customer = { firstName: 'Mona', lastName: 'A', status: 'active', deletedAt: null };
  m.auth.setCustomerStatus.mockResolvedValue(undefined);
  m.auth.eraseAccount.mockResolvedValue({ crmChecked: true, crmAmbiguous: false });
  m.backorders = [
    {
      id: 'B1',
      qty: 5,
      qtyFulfilled: 2,
      product: { name: 'Ring' },
      orderItem: { order: { orderNumber: 'ORD-9' } },
    },
  ];
  m.cancelBackorder.mockResolvedValue({});
  m.wh.getWarehouse.mockResolvedValue({
    id: 'W1',
    name: 'Cairo',
    code: 'CAI',
    updatedAt: '2026-11-14',
    priority: 1,
  });
  m.wh.getProductStock.mockResolvedValue([{ warehouseId: 'W1', quantity: 10 }]);
  m.wh.adjustStock.mockResolvedValue({ newQuantity: 15 });
  m.wh.updateWarehouse.mockResolvedValue({});
  m.wh.listWarehouses.mockResolvedValue([{ code: 'CAI' }]);
  m.wh.createWarehouse.mockResolvedValue({ id: 'W2', code: 'ALX' });
  m.getSupplier.mockResolvedValue({ id: 'SU1', name: 'Acme', isActive: true });
  m.listSuppliers.mockResolvedValue([]);
  m.createSupplier.mockResolvedValue({ id: 'SU2' });
  m.po.get.mockResolvedValue({
    id: 'PO1',
    poNumber: 'PO-1',
    status: 'draft',
    updatedAt: '2026-11-14',
    supplier: { name: 'Acme' },
    items: [{ id: 'I1', qty: 10, qtyReceived: 0, unitCost: 500, product: { name: 'Ring' } }],
  });
  m.po.create.mockResolvedValue({ id: 'PO2' });
  m.po.cancel.mockResolvedValue({});
  m.po.receive.mockResolvedValue({ po: { status: 'received' } });
  m.ship.get.mockResolvedValue({
    shipment: null,
    orderStatus: 'confirmed',
    canBook: true,
    codAmount: 4000,
    carriers: [{ code: 'bosta' }, { code: 'manual' }],
  });
  m.ship.create.mockResolvedValue({ id: 'SH1', status: 'created' });
  m.ship.cancel.mockResolvedValue({ status: 'cancelled' });
  m.gold.getState.mockResolvedValue({
    settings: { jumpConfirmBps: 500 },
    rates: [
      { karat: 24, ratePerGram: 500000 },
      { karat: 21, ratePerGram: 400000 },
    ],
  });
  m.gold.applyRates.mockResolvedValue({ applied: [], pending: [], repriced: 3 });
  m.dbRows.app = {
    id: 'A1',
    businessName: 'Biz',
    status: 'pending',
    groupId: null,
    updatedAt: '2026-11-14',
  };
  m.wholesale.approve.mockResolvedValue({ status: 'approved' });
  m.wholesale.reject.mockResolvedValue({ status: 'rejected' });
  m.wholesale.revoke.mockResolvedValue({ membership: 'removed' });
  m.orders = [];
  m.product = { inventory: 10, costPrice: 500, variants: [] };
  m.adj.create.mockResolvedValue({ id: 'ADJ1' });
  m.adj.post.mockResolvedValue({ id: 'ADJ1' });
  m.count.open.mockResolvedValue({ id: 'CS1' });
  m.count.line.mockResolvedValue({});
  m.count.close.mockResolvedValue({});
  m.count.reconcile.mockResolvedValue({
    adjustmentId: 'ADJ2',
    linesReconciled: 1,
    zeroVarianceLines: 0,
  });
  m.eta.list.mockResolvedValue([
    {
      id: 'E1',
      kind: 'sale',
      seq: 1,
      status: 'failed',
      errorMessage: 'bad key',
      totalPiastres: 12500,
    },
  ]);
  m.eta.retry.mockResolvedValue(true);
  m.invoice.recipient.mockResolvedValue({
    to: 'mona@example.com',
    orderNumber: 'ORD-1',
    subject: 'Invoice ORD-1',
  });
  m.invoice.queue.mockResolvedValue(undefined);
});

type Case = {
  name: string;
  args: Record<string, unknown>;
  deny: string;
  spy: () => ReturnType<typeof vi.fn>;
  reasons: string[];
  before?: () => void;
};
const confirms: Case[] = [
  {
    name: 'order_refund',
    args: { orderId: 'O1' },
    deny: 'staff',
    spy: () => m.refund,
    reasons: ['money', 'customer_message', 'irreversible'],
  },
  {
    name: 'instapay_confirm_order',
    args: { orderId: 'O1' },
    deny: 'customer',
    spy: () => m.ip.confirm,
    reasons: ['money', 'irreversible'],
  },
  {
    name: 'instapay_reject_receipt',
    args: { orderId: 'O1', receiptId: 'RC1', note: 'wrong amount' },
    deny: 'customer',
    spy: () => m.ip.rejectReceipt,
    reasons: ['customer_message', 'irreversible'],
  },
  {
    name: 'customer_set_status',
    args: { customerId: 'C1', status: 'suspended' },
    deny: 'staff',
    spy: () => m.auth.setCustomerStatus,
    reasons: ['irreversible'],
  },
  {
    name: 'customer_erase',
    args: { customerId: 'C1' },
    deny: 'staff',
    spy: () => m.auth.eraseAccount,
    reasons: ['delete', 'irreversible'],
  },
  {
    name: 'backorder_cancel',
    args: { backorderId: 'B1', reason: 'gone' },
    deny: 'staff',
    spy: () => m.cancelBackorder,
    reasons: ['money', 'customer_message', 'irreversible'],
  },
  {
    name: 'supplier_create',
    args: { name: 'Acme2' },
    deny: 'staff',
    spy: () => m.createSupplier,
    reasons: ['irreversible'],
  },
  {
    name: 'purchase_order_create',
    args: { supplierId: 'SU1', items: [{ productId: 'P1', qty: 2, unitCostEgp: 12.5 }] },
    deny: 'staff',
    spy: () => m.po.create,
    reasons: ['irreversible'],
  },
  {
    name: 'purchase_order_cancel',
    args: { poId: 'PO1' },
    deny: 'staff',
    spy: () => m.po.cancel,
    reasons: ['irreversible'],
  },
  {
    name: 'purchase_order_receive',
    args: { poId: 'PO1', receipts: [{ poItemId: 'I1', qtyReceived: 4 }] },
    deny: 'staff',
    spy: () => m.po.receive,
    reasons: ['money', 'irreversible'],
  },
  {
    name: 'shipping_book',
    args: { orderId: 'O1', carrier: 'bosta' },
    deny: 'staff',
    spy: () => m.ship.create,
    reasons: ['money'],
  },
  {
    name: 'shipment_cancel',
    args: { orderId: 'O1' },
    deny: 'staff',
    spy: () => m.ship.cancel,
    reasons: ['irreversible'],
    before: () =>
      m.ship.get.mockResolvedValue({
        shipment: { id: 'SH1', status: 'created', carrier: 'bosta' },
        orderStatus: 'shipped',
        canBook: false,
        codAmount: 0,
        carriers: [],
      }),
  },
  {
    name: 'stock_adjustment_create',
    args: { type: 'damage', items: [{ productId: 'P1', newQty: 7 }] },
    deny: 'staff',
    spy: () => m.adj.post,
    reasons: ['money', 'irreversible'],
  },
  {
    name: 'order_invoice_email',
    args: { orderId: 'O1' },
    deny: 'customer',
    spy: () => m.invoice.queue,
    reasons: ['customer_message', 'irreversible'],
  },
  {
    name: 'eta_receipt_retry',
    args: { orderId: 'O1', receiptId: 'E1' },
    deny: 'staff',
    spy: () => m.eta.retry,
    reasons: ['money', 'irreversible'],
  },
  {
    name: 'gold_rate_set',
    args: { rates: [{ karat: 21, ratePerGramEgp: 4100 }] },
    deny: 'staff',
    spy: () => m.gold.applyRates,
    reasons: ['money'],
  },
  {
    name: 'wholesale_decide',
    args: { applicationId: 'A1', decision: 'approve', groupId: 'G1' },
    deny: 'staff',
    spy: () => m.wholesale.approve,
    reasons: ['customer_message', 'irreversible'],
  },
  {
    name: 'wholesale_revoke',
    args: { applicationId: 'A1' },
    deny: 'staff',
    spy: () => m.wholesale.revoke,
    reasons: ['irreversible'],
    before: () => {
      (m.dbRows.app as Record<string, unknown>).status = 'approved';
    },
  },
];

describe('ops confirm tools', () => {
  for (const c of confirms) {
    describe(c.name, () => {
      beforeEach(() => c.before?.());
      const run = async (role = 'store_admin') => {
        const t = tool(c.name);
        const args = parse(c.name, c.args);
        return { t, args, d: await t.preview!(ctx(role), args) };
      };

      it('is confirm class, takes no store id, and an irreversible one declares no inverse', () => {
        const t = tool(c.name);
        expect(t.policy).toBe('confirm');
        expect(JSON.stringify(t.jsonSchema)).not.toMatch(/store_?id/i);
        if (t.undo === 'irreversible') expect(t.inverse).toBeUndefined();
      });

      it('preview has rows and an etag; apply runs as the assistant with the session store', async () => {
        const { t, args, d } = await run();
        expect(d.rows.length).toBeGreaterThan(0);
        expect(d.etag).toMatch(/^[0-9a-f]{32}$/);
        const r = await t.apply!(ctx(), args, d);
        expect(r.ok).toBe(true);
        expect(c.spy()).toHaveBeenCalledTimes(1);
        expect(m.insertAuditLog.mock.calls[0][0].details).toMatchObject({
          actor: 'assistant',
          phase: 'intent',
          tool: c.name,
        });
      });

      it('reports the confirm reasons the registry flags demand', async () => {
        const { t, d } = await run();
        const { policy, reasons } = effectivePolicy(t, d);
        expect(policy).toBe('confirm');
        expect(reasons).toEqual(expect.arrayContaining(c.reasons));
      });

      it('a role without the route gate gets ToolForbidden and nothing runs', async () => {
        const { t, args, d } = await run();
        await expect(t.apply!(ctx(c.deny), args, d)).rejects.toBeInstanceOf(ToolForbidden);
        expect(c.spy()).not.toHaveBeenCalled();
        expect(m.insertAuditLog).not.toHaveBeenCalled();
      });
    });
  }
});

describe('order_refund', () => {
  it('the amount shown and sent is the remaining balance from state(), not an argument', async () => {
    const t = tool('order_refund');
    expect(t.args.safeParse({ orderId: 'O1', amount: 1 }).success).toBe(false);
    const args = parse('order_refund', { orderId: 'O1', reason: 'damaged' });
    const d = await t.preview!(ctx(), args);
    expect(d.rows.find(r => r.label.en === 'Refunded now (EGP)')!.after).toBe('75');
    await t.apply!(ctx(), args, d);
    expect(m.refund.mock.calls[0][0]).toMatchObject({
      storeId: 'S1',
      orderId: 'O1',
      amount: 7500,
      reason: 'damaged',
    });
    expect(m.refund.mock.calls[0][0].idempotencyKey).toMatch(/^[A-Za-z0-9._:-]{8,128}$/);
  });
  it('refuses cod/instapay payments, fully refunded and unknown orders at preview', async () => {
    const a = parse('order_refund', { orderId: 'O1' });
    m.lookup.mockResolvedValue(refundOk({ provider: 'instapay' }));
    await expect(tool('order_refund').preview!(ctx(), a)).rejects.toThrow(
      /not paid through an online gateway/
    );
    m.lookup.mockResolvedValue(refundOk({ refundedAmount: 10000 }));
    await expect(tool('order_refund').preview!(ctx(), a)).rejects.toThrow(/Nothing is left/);
    m.lookup.mockResolvedValue({ kind: 'not_found' });
    await expect(tool('order_refund').preview!(ctx(), a)).rejects.toThrow(/not found/);
    expect(m.refund).not.toHaveBeenCalled();
  });
});

describe('instapay and customer guards', () => {
  it('an order that is not waiting for a transfer cannot be confirmed', async () => {
    m.order = { ...m.order, status: 'confirmed' };
    await expect(
      tool('instapay_confirm_order').preview!(
        ctx(),
        parse('instapay_confirm_order', { orderId: 'O1' })
      )
    ).rejects.toThrow(/not waiting/);
  });
  it('an unknown receipt id is refused and the rejection note is carried verbatim in the payload', async () => {
    const t = tool('instapay_reject_receipt');
    await expect(
      t.preview!(
        ctx(),
        parse('instapay_reject_receipt', { orderId: 'O1', receiptId: 'NOPE', note: 'abc' })
      )
    ).rejects.toThrow(/not found/);
    const d = await t.preview!(
      ctx(),
      parse('instapay_reject_receipt', { orderId: 'O1', receiptId: 'RC1', note: 'المبلغ غلط' })
    );
    expect(JSON.stringify(d.payload)).toContain('المبلغ غلط');
  });
  it('a foreign customer id never reaches the service', async () => {
    m.assertCustomer.mockRejectedValue(new Error('Customer not found'));
    for (const n of ['customer_set_status', 'customer_erase']) {
      const t = tool(n);
      const args = parse(
        n,
        n === 'customer_erase' ? { customerId: 'X' } : { customerId: 'X', status: 'suspended' }
      );
      await expect(t.preview!(ctx(), args)).rejects.toThrow('not found');
      await expect(t.apply!(ctx(), args, {} as never)).rejects.toThrow('not found');
    }
    expect(m.auth.setCustomerStatus).not.toHaveBeenCalled();
    expect(m.auth.eraseAccount).not.toHaveBeenCalled();
  });
});

describe('foreign ids for the other targets never reach run', () => {
  it('backorder, supplier, purchase order, application, warehouse', async () => {
    m.backorders = [];
    await expect(
      tool('backorder_cancel').preview!(
        ctx(),
        parse('backorder_cancel', { backorderId: 'F', reason: 'x' })
      )
    ).rejects.toThrow(/not found/);
    m.getSupplier.mockResolvedValue(null);
    await expect(
      tool('purchase_order_create').preview!(
        ctx(),
        parse('purchase_order_create', {
          supplierId: 'F',
          items: [{ productId: 'P', qty: 1, unitCostEgp: 1 }],
        })
      )
    ).rejects.toThrow(/not found/);
    m.po.get.mockResolvedValue(null);
    await expect(
      tool('purchase_order_cancel').preview!(ctx(), parse('purchase_order_cancel', { poId: 'F' }))
    ).rejects.toThrow(/not found/);
    m.dbRows.app = null;
    await expect(
      tool('wholesale_revoke').preview!(ctx(), parse('wholesale_revoke', { applicationId: 'F' }))
    ).rejects.toThrow(/not found/);
    m.wh.getWarehouse.mockRejectedValue(new Error('Warehouse not found'));
    await expect(
      tool('warehouse_update').preview!(
        ctx(),
        parse('warehouse_update', { warehouseId: 'F', name: 'n' })
      )
    ).rejects.toThrow(/not found/);
    for (const s of [
      m.cancelBackorder,
      m.po.create,
      m.po.cancel,
      m.wholesale.revoke,
      m.wh.updateWarehouse,
    ])
      expect(s).not.toHaveBeenCalled();
  });
  it('product refs are declared for warehouse stock and purchase orders', () => {
    expect(
      tool('warehouse_stock_adjust').refs!({ warehouseId: 'W1', productId: 'P1' } as never)
    ).toEqual([{ kind: 'product', id: 'P1' }]);
    expect(tool('order_refund').refs!({ orderId: 'O1' } as never)).toEqual([
      { kind: 'order', id: 'O1' },
    ]);
  });
});

describe('reversible previews and inverses', () => {
  it('warehouse_update restores the BEFORE values', async () => {
    const t = tool('warehouse_update');
    const args = parse('warehouse_update', { warehouseId: 'W1', name: 'New' });
    const d = await t.preview!(ctx(), args);
    expect(t.policy).toBe('preview');
    expect(t.inverse!(ctx(), args, d, { ok: true, etagAfter: 'x' })).toEqual({
      tool: 'warehouse_update',
      args: { warehouseId: 'W1', name: 'Cairo' },
    });
    await t.apply!(ctx(), args, d);
    expect(m.wh.updateWarehouse).toHaveBeenCalledWith('S1', 'W1', { name: 'New' });
  });
  it('warehouse_create inverse switches the new warehouse off; a taken code is refused', async () => {
    const t = tool('warehouse_create');
    const args = parse('warehouse_create', { name: 'Alex', code: 'ALX' });
    const d = await t.preview!(ctx(), args);
    const r = await t.apply!(ctx(), args, d);
    expect(t.inverse!(ctx(), args, d, r)).toEqual({
      tool: 'warehouse_update',
      args: { warehouseId: 'W2', isActive: false },
    });
    await expect(
      t.preview!(ctx(), parse('warehouse_create', { name: 'Cairo2', code: 'CAI' }))
    ).rejects.toThrow(/already exists/);
  });
  it('warehouse_stock_adjust: a 25-unit add shows before/after and its inverse subtracts, clamped at zero', async () => {
    const t = tool('warehouse_stock_adjust');
    const args = parse('warehouse_stock_adjust', {
      warehouseId: 'W1',
      productId: 'P1',
      delta: -25,
    });
    const d = await t.preview!(ctx(), args);
    expect(d.rows[0]).toMatchObject({ before: 10, after: 0 });
    expect(t.inverse!(ctx(), args, d, { ok: true, etagAfter: 'x' })).toEqual({
      tool: 'warehouse_stock_adjust',
      args: { ...args, delta: 10 },
    });
  });
  it('customer_intelligence_settings restores the previous switches', async () => {
    const t = tool('customer_intelligence_settings');
    m.featureEnabled.mockResolvedValue(false);
    const args = parse('customer_intelligence_settings', { hints: true, sharing: true });
    const d = await t.preview!(ctx(), args);
    await t.apply!(ctx(), args, d);
    expect(m.setFeature).toHaveBeenCalledWith('S1', 'customer_intelligence', true, 'u1');
    expect(m.setCiSharing).toHaveBeenCalledWith('S1', true);
    expect(t.inverse!(ctx(), args, d, { ok: true, etagAfter: 'x' })).toEqual({
      tool: 'customer_intelligence_settings',
      args: { hints: false, sharing: false },
    });
  });
});

describe('gold, shipping, purchase orders, wholesale specifics', () => {
  it('gold_rate_set converts EGP to piasters, flags changesPrice, warns on a big jump and restores the old rate', async () => {
    const t = tool('gold_rate_set');
    const args = parse('gold_rate_set', { rates: [{ karat: 21, ratePerGramEgp: 4400 }] });
    const d = await t.preview!(ctx(), args);
    expect(d.changesPrice).toBe(true);
    expect(d.rows.some(r => r.label.en.startsWith('Warning'))).toBe(true);
    expect(t.inverse!(ctx(), args, d, { ok: true, etagAfter: 'x' })).toEqual({
      tool: 'gold_rate_set',
      args: { rates: [{ karat: 21, ratePerGramEgp: 4000 }] },
    });
    await t.apply!(ctx(), args, d);
    expect(m.gold.applyRates.mock.calls[0][1]).toEqual({
      rates: [{ karat: 21, ratePerGram: 440000 }],
      confirm: true,
    });
  });
  it('the same receipt line twice and the same karat twice are refused, before any write', async () => {
    const line = { poItemId: 'I1', qtyReceived: 1 };
    await expect(
      tool('purchase_order_receive').preview!(
        ctx(),
        parse('purchase_order_receive', { poId: 'PO1', receipts: [line, { ...line }] })
      )
    ).rejects.toMatchObject({ code: 'PO_ITEM_TWICE' });
    await expect(
      tool('gold_rate_set').preview!(
        ctx(),
        parse('gold_rate_set', {
          rates: [
            { karat: 21, ratePerGramEgp: 4400 },
            { karat: 21, ratePerGramEgp: 4500 },
          ],
        })
      )
    ).rejects.toThrow(/karat may appear only once/);
    expect(m.po.receive).not.toHaveBeenCalled();
    expect(m.gold.applyRates).not.toHaveBeenCalled();
  });
  it('purchase_order_create converts unit cost to piasters; receive refuses a line of another order', async () => {
    const t = tool('purchase_order_create');
    const args = parse('purchase_order_create', {
      supplierId: 'SU1',
      items: [{ productId: 'P1', qty: 2, unitCostEgp: 12.5 }],
    });
    await t.apply!(ctx(), args, await t.preview!(ctx(), args));
    expect(m.po.create.mock.calls[0][0].items[0]).toEqual({
      productId: 'P1',
      qty: 2,
      unitCost: 1250,
    });
    await expect(
      tool('purchase_order_receive').preview!(
        ctx(),
        parse('purchase_order_receive', {
          poId: 'PO1',
          receipts: [{ poItemId: 'ZZ', qtyReceived: 1 }],
        })
      )
    ).rejects.toThrow(/not on this purchase order/);
  });
  it('shipping_book refuses an unconnected carrier, an order that cannot ship and a manual one without tracking', async () => {
    const t = tool('shipping_book');
    await expect(
      t.preview!(ctx(), parse('shipping_book', { orderId: 'O1', carrier: 'aramex' }))
    ).rejects.toThrow(/not connected/);
    await expect(
      t.preview!(ctx(), parse('shipping_book', { orderId: 'O1', carrier: 'manual' }))
    ).rejects.toThrow(/courier name/);
    m.ship.get.mockResolvedValue({
      shipment: null,
      orderStatus: 'delivered',
      canBook: false,
      codAmount: 0,
      carriers: [],
    });
    await expect(t.preview!(ctx(), parse('shipping_book', { orderId: 'O1' }))).rejects.toThrow(
      /cannot be shipped/
    );
    expect(m.ship.create).not.toHaveBeenCalled();
  });
  it('shipping_book names "shipped" on its completed audit row only when THIS call made the booking', async () => {
    const t = tool('shipping_book');
    const args = parse('shipping_book', { orderId: 'O1', carrier: 'bosta' });
    const completed = () =>
      m.auditLog.mock.calls.map(c => c[0]).filter(e => e.details.phase === 'completed');
    // the service says it booked
    m.ship.create.mockImplementation(async (_s, _o, _c, opts) => {
      opts.outcome.booked = true;
      return { id: 'SH1', status: 'created' };
    });
    await t.apply!(ctx(), args, await t.preview!(ctx(), args));
    expect(completed()).toHaveLength(1);
    expect(completed()[0].details).toMatchObject({ toStatus: 'shipped', via: 'assistant' });
    // the service returns a row another call booked: no status is named, so nobody is credited with "Order shipped"
    m.auditLog.mockClear();
    m.ship.create.mockImplementation(async () => ({ id: 'SH0', status: 'created' }));
    await t.apply!(ctx(), args, await t.preview!(ctx(), args));
    expect(completed()).toHaveLength(1);
    expect(completed()[0].details).not.toHaveProperty('toStatus');
    // the intent row never names a status either way
    for (const c of m.insertAuditLog.mock.calls)
      expect(c[0].details).not.toHaveProperty('toStatus');
  });
  it('shipping_book names the cash, says when nothing is collected, says why it refuses, and carries the amount it showed', async () => {
    const t = tool('shipping_book');
    const args = parse('shipping_book', { orderId: 'O1', carrier: 'bosta' });
    const owed = await t.preview!(ctx(), args);
    expect(owed.summary.en).toMatch(/courier collects 40 EGP/);
    expect(owed.summary.ar).toContain('الكوريير هيحصّل');
    await t.apply!(ctx(), args, owed);
    expect(m.ship.create.mock.calls[0][3]).toMatchObject({ expectedCod: 4000 });

    m.ship.get.mockResolvedValue({
      shipment: null,
      orderStatus: 'confirmed',
      canBook: true,
      codAmount: 0,
      carriers: [{ code: 'bosta' }],
      cash: { ok: true, amount: 0, why: 'paid' },
    });
    const paid = await t.preview!(ctx(), args);
    expect(paid.summary.en).toMatch(/collects nothing because the order is paid/);

    m.ship.get.mockResolvedValue({
      shipment: null,
      orderStatus: 'confirmed',
      canBook: true,
      codAmount: 0,
      carriers: [{ code: 'bosta' }],
      cash: {
        ok: false,
        code: 'CASH_UNCLEAR',
        reason: 'no_cod_row',
        message: 'Not paid, no cash amount.',
      },
    });
    await expect(t.preview!(ctx(), args)).rejects.toThrow(/Not paid, no cash amount/);
  });
  it('shipping_book is compensating with shipment_cancel as its inverse', async () => {
    const t = tool('shipping_book');
    expect(t.undo).toBe('compensating');
    const args = parse('shipping_book', { orderId: 'O1' });
    expect(
      t.inverse!(ctx(), args, await t.preview!(ctx(), args), { ok: true, etagAfter: 'x' })
    ).toEqual({ tool: 'shipment_cancel', args: { orderId: 'O1' } });
  });
  it('wholesale_decide needs a group to approve and only decides a pending application', async () => {
    const t = tool('wholesale_decide');
    await expect(
      t.preview!(ctx(), parse('wholesale_decide', { applicationId: 'A1', decision: 'approve' }))
    ).rejects.toThrow(/customer group/);
    (m.dbRows.app as Record<string, unknown>).status = 'approved';
    await expect(
      t.preview!(ctx(), parse('wholesale_decide', { applicationId: 'A1', decision: 'reject' }))
    ).rejects.toThrow(/already decided/);
  });
});

describe('free reads', () => {
  it('are free, need an owner or staff role and the plan feature', async () => {
    const t = tool('payment_abandonments_list');
    expect(t.policy).toBe('free');
    m.orders = [
      {
        orderNumber: 'O-1',
        status: 'pending',
        paymentStatus: 'unpaid',
        total: 5000,
        currency: 'EGP',
        paymentGatewayAbandonedAt: new Date(),
        payments: [{ provider: 'paymob' }],
      },
    ];
    const out = (await t.read!(ctx('staff'), {})) as {
      abandonedCount: number;
      latest: Array<Record<string, unknown>>;
    };
    expect(out.abandonedCount).toBe(1);
    expect(out.latest[0]).toMatchObject({ orderNumber: 'O-1', totalEgp: '50' });
    expect(JSON.stringify(out)).not.toMatch(/phone|email/i);
    await expect(t.read!(ctx('customer'), {})).rejects.toThrow();
    m.featureEnabled.mockResolvedValue(false);
    await expect(t.read!(ctx(), {})).rejects.toThrow();
    const e = tool('payment_events_for_order');
    expect(e.policy).toBe('free');
    await expect(e.read!(ctx('customer'), { orderId: 'O1' })).rejects.toThrow();
    expect(e.refs!({ orderId: 'O1' } as never)).toEqual([{ kind: 'order', id: 'O1' }]);
  });
});

describe('stock adjustment, count, invoice e-mail, ETA', () => {
  it('stock_adjustment_create shows quantities and the cost impact read from state, posts the created draft', async () => {
    const t = tool('stock_adjustment_create');
    const args = parse('stock_adjustment_create', {
      type: 'damage',
      reason: 'broken',
      items: [{ productId: 'P1', newQty: 7 }],
    });
    const d = await t.preview!(ctx(), args);
    expect(d.rows.find(r => r.label.en === 'Cost impact (EGP)')!.after).toBe('-15');
    expect(d.affectedCount).toBe(1);
    await t.apply!(ctx(), args, d);
    expect(m.adj.create.mock.calls[0][0]).toMatchObject({
      storeId: 'S1',
      type: 'damage',
      createdBy: 'u1',
    });
    expect(m.adj.post).toHaveBeenCalledWith('S1', 'ADJ1', 'u1');
  });
  it('stock_adjustment_create refuses variant products and an adjustment that changes nothing', async () => {
    const t = tool('stock_adjustment_create');
    m.product.variants = [{}];
    await expect(
      t.preview!(
        ctx(),
        parse('stock_adjustment_create', { type: 'loss', items: [{ productId: 'P1', newQty: 1 }] })
      )
    ).rejects.toThrow(/has variants/);
    m.product.variants = [];
    await expect(
      t.preview!(
        ctx(),
        parse('stock_adjustment_create', { type: 'loss', items: [{ productId: 'P1', newQty: 10 }] })
      )
    ).rejects.toThrow(/equals the current stock/);
    expect(m.adj.create).not.toHaveBeenCalled();
  });
  it('barcode_count_set is a confirm-class money tool: opens, counts, closes, reconciles; its inverse recounts the old numbers', async () => {
    const t = tool('barcode_count_set');
    expect(t.policy).toBe('confirm');
    expect(t.money).toBe(true);
    expect(t.undo).toBe('compensating');
    const args = parse('barcode_count_set', { lines: [{ productId: 'P1', countedQty: 12 }] });
    const d = await t.preview!(ctx(), args);
    expect(d.rows[0]).toMatchObject({ before: 10 });
    expect(d.rows.find(r => r.label.en === 'Cost impact (EGP)')!.after).toBe('10');
    const r = await t.apply!(ctx(), args, d);
    expect(m.count.open).toHaveBeenCalledWith('S1', 'u1', undefined);
    expect(m.count.line).toHaveBeenCalledWith('S1', 'CS1', { productId: 'P1', countedQty: 12 });
    expect(m.count.close).toHaveBeenCalledWith('S1', 'CS1');
    expect(m.count.reconcile).toHaveBeenCalledWith('S1', 'CS1', 'u1');
    expect(t.inverse!(ctx(), args, d, r)).toEqual({
      tool: 'barcode_count_set',
      args: { note: 'undo', lines: [{ productId: 'P1', countedQty: 10 }] },
    });
    await expect(t.apply!(ctx('staff'), args, d)).rejects.toBeInstanceOf(ToolForbidden);
  });
  it('order_invoice_email puts the recipient and exact subject on the card and refuses an order with no e-mail', async () => {
    const t = tool('order_invoice_email');
    const d = await t.preview!(ctx(), parse('order_invoice_email', { orderId: 'O1' }));
    expect(d.rows.some(r => r.after === 'mona@example.com')).toBe(true);
    expect(d.rows.some(r => r.after === 'Invoice ORD-1')).toBe(true);
    m.invoice.recipient.mockResolvedValue({ to: null, orderNumber: 'ORD-1' });
    await expect(
      t.preview!(ctx(), parse('order_invoice_email', { orderId: 'O1' }))
    ).rejects.toThrow(/no customer email/);
  });
  it('eta_receipt_retry takes the amount from the receipt and only re-issues the latest failed or rejected one', async () => {
    const t = tool('eta_receipt_retry');
    const d = await t.preview!(
      ctx(),
      parse('eta_receipt_retry', { orderId: 'O1', receiptId: 'E1' })
    );
    expect(d.rows.find(r => r.label.en === 'Amount (EGP)')!.after).toBe('125');
    await expect(
      t.preview!(ctx(), parse('eta_receipt_retry', { orderId: 'O1', receiptId: 'NOPE' }))
    ).rejects.toThrow(/not found/);
    m.eta.list.mockResolvedValue([
      { id: 'E1', kind: 'sale', seq: 1, status: 'failed', totalPiastres: 100 },
      { id: 'E2', kind: 'sale', seq: 2, status: 'queued', totalPiastres: 100 },
    ]);
    await expect(
      t.preview!(ctx(), parse('eta_receipt_retry', { orderId: 'O1', receiptId: 'E1' }))
    ).rejects.toThrow(/latest/);
    m.eta.list.mockResolvedValue([
      { id: 'E1', kind: 'sale', seq: 1, status: 'accepted', totalPiastres: 100 },
    ]);
    await expect(
      t.preview!(ctx(), parse('eta_receipt_retry', { orderId: 'O1', receiptId: 'E1' }))
    ).rejects.toThrow(/failed or rejected/);
  });
});

describe('registry parity', () => {
  it('the engine adapter contract has no problem with the ops tools', async () => {
    const { loadStoreRegistry, storeRegistry } = await import('@api/smart-layer/registry');
    await loadStoreRegistry();
    const problems = checkAdapterContract({
      registry: () => storeRegistry(),
      tools: () => opsTools(),
    } as unknown as SmartLayerAdapter);
    // assistant-registry.mjs is regenerated by the controller after the capability JSON undo classes change (E2 fixed the
    // `unclassified` ones); until then only that one message is expected, anything else is a real parity break.
    expect(problems.filter(p => !/is weaker than registry unclassified$/.test(p))).toEqual([]);
  });
});

// ---- review fix round (PR #802) ----------------------------------------------------------------------------------------------------------
type Gate = {
  name: string;
  args: Record<string, unknown>;
  deny: string;
  feature?: string;
  before?: () => void;
};
const gateCases: Gate[] = [
  ...confirms.map(c => ({
    name: c.name,
    args: c.args,
    deny: c.deny,
    before: c.before,
    feature: {
      backorder_cancel: 'inventory.backorder',
      supplier_create: 'accounting.basic',
      purchase_order_create: 'inventory.purchase_orders',
      purchase_order_cancel: 'inventory.purchase_orders',
      purchase_order_receive: 'inventory.purchase_orders',
      shipping_book: 'shipping_carriers',
      shipment_cancel: 'shipping_carriers',
      wholesale_decide: 'b2b.wholesale',
      stock_adjustment_create: 'inventory.bulk_adjustments',
      order_invoice_email: 'accounting.invoicing',
      eta_receipt_retry: 'eta_ereceipt',
    }[c.name],
  })),
  {
    name: 'warehouse_update',
    args: { warehouseId: 'W1', name: 'N' },
    deny: 'staff',
    feature: 'inventory.multi_warehouse',
  },
  {
    name: 'warehouse_set_default',
    args: { warehouseId: 'W2' },
    deny: 'staff',
    feature: 'inventory.multi_warehouse',
  },
  {
    name: 'warehouse_create',
    args: { name: 'Fresh', code: 'NEW1' },
    deny: 'staff',
    feature: 'inventory.multi_warehouse',
  },
  {
    name: 'warehouse_stock_adjust',
    args: { warehouseId: 'W1', productId: 'P1', delta: 5 },
    deny: 'staff',
    feature: 'inventory.multi_warehouse',
  },
  { name: 'customer_intelligence_settings', args: { hints: true }, deny: 'staff' },
];
// barcode_count_set is in `confirms`? it is not (it was a preview): add it with its feature
gateCases.push({
  name: 'barcode_count_set',
  args: { lines: [{ productId: 'P1', countedQty: 12 }] },
  deny: 'staff',
  feature: 'inventory.barcode',
});

describe('every ops tool: role gate at preview and apply, plan feature gate', () => {
  beforeEach(() => {
    m.wh.listWarehouses.mockResolvedValue([
      { id: 'W1', code: 'CAI', name: 'Cairo', isDefault: true },
      { id: 'W2', code: 'ALX', name: 'Alex', isDefault: false },
    ]);
  });
  for (const c of gateCases) {
    describe(c.name, () => {
      beforeEach(() => c.before?.());
      it('a role without the route gate never gets a card (preview refused)', async () => {
        await expect(tool(c.name).preview!(ctx(c.deny), parse(c.name, c.args))).rejects.toThrow(
          /FORBIDDEN/
        );
      });
      it('a role without the route gate is refused at apply (ToolForbidden), nothing is audited', async () => {
        const t = tool(c.name);
        const args = parse(c.name, c.args);
        const d = await t.preview!(ctx(), args);
        await expect(t.apply!(ctx(c.deny), args, d)).rejects.toBeInstanceOf(ToolForbidden);
        expect(m.insertAuditLog).not.toHaveBeenCalled();
      });
      if (c.feature)
        it(`the plan feature ${c.feature} is checked at preview and at apply (that key, not another)`, async () => {
          const t = tool(c.name);
          const args = parse(c.name, c.args);
          const d = await t.preview!(ctx(), args);
          m.featureEnabled.mockImplementation(async (_s: string, k: string) => k !== c.feature);
          await expect(t.preview!(ctx(), args)).rejects.toThrow(/FORBIDDEN/);
          await expect(t.apply!(ctx(), args, d)).rejects.toBeInstanceOf(ToolForbidden);
          expect(m.insertAuditLog).not.toHaveBeenCalled();
        });
    });
  }
  it('the payment abandonments read is refused when payment_abandonment is off (that key)', async () => {
    m.featureEnabled.mockImplementation(
      async (_s: string, k: string) => k !== 'payment_abandonment'
    );
    const err = await tool('payment_abandonments_list').read!(ctx(), {}).then(
      () => null,
      (e: unknown) => e
    );
    expect((err as Error).message).toMatch(/FORBIDDEN: feature payment_abandonment/);
    expect(err).not.toBeInstanceOf(ToolForbidden); // the plan refused, not the role
  });
});

describe('refund idempotency key', () => {
  const keyFor = async (refundedAmount: number, conversationId = 'c1') => {
    m.lookup.mockResolvedValue(refundOk({ refundedAmount }));
    const t = tool('order_refund');
    const args = parse('order_refund', { orderId: 'O1' });
    const c = { ...ctx(), conversationId };
    const d = await t.preview!(c, args);
    await t.apply!(c, args, d);
    return m.refund.mock.calls.at(-1)![0].idempotencyKey as string;
  };
  it('the same card gives the same key, a different refunded balance or conversation gives another', async () => {
    const a = await keyFor(2500);
    expect(await keyFor(2500)).toBe(a);
    expect(await keyFor(5000)).not.toBe(a);
    expect(await keyFor(2500, 'c2')).not.toBe(a);
    expect(a).toContain('O1');
  });
});

describe('service errors are refused at preview with their own code', () => {
  const code = (p: Promise<unknown>) =>
    expect(p).rejects.toMatchObject({ code: expect.any(String) });
  it('ALREADY_SHIPPED, NOT_APPROVED, CUSTOMER_DELETED, PO_NOT_CANCELLABLE', async () => {
    m.ship.get.mockResolvedValue({
      shipment: { id: 'SH1', status: 'created', carrier: 'bosta' },
      orderStatus: 'confirmed',
      canBook: true,
      codAmount: 0,
      carriers: [{ code: 'bosta' }],
    });
    await expect(
      tool('shipping_book').preview!(ctx(), parse('shipping_book', { orderId: 'O1' }))
    ).rejects.toMatchObject({ code: 'ALREADY_SHIPPED' });
    await expect(
      tool('wholesale_revoke').preview!(ctx(), parse('wholesale_revoke', { applicationId: 'A1' }))
    ).rejects.toMatchObject({ code: 'NOT_APPROVED' });
    m.customer = { firstName: 'M', lastName: 'A', status: 'active', deletedAt: new Date() };
    await expect(
      tool('customer_set_status').preview!(
        ctx(),
        parse('customer_set_status', { customerId: 'C1', status: 'suspended' })
      )
    ).rejects.toMatchObject({ code: 'CUSTOMER_DELETED' });
    m.po.get.mockResolvedValue({
      id: 'PO1',
      poNumber: 'PO-1',
      status: 'received',
      supplier: { name: 'A' },
      items: [],
    });
    await expect(
      tool('purchase_order_cancel').preview!(ctx(), parse('purchase_order_cancel', { poId: 'PO1' }))
    ).rejects.toMatchObject({ code: 'PO_NOT_CANCELLABLE' });
    void code;
  });
});

describe('review fixes', () => {
  it('wholesale_decide: an approval carries no note (refused), a rejection shows it on the card', async () => {
    const t = tool('wholesale_decide');
    await expect(
      t.preview!(
        ctx(),
        parse('wholesale_decide', {
          applicationId: 'A1',
          decision: 'approve',
          groupId: 'G1',
          note: 'welcome',
        })
      )
    ).rejects.toMatchObject({ code: 'NOTE_NOT_SENT_ON_APPROVE' });
    const approve = await t.preview!(
      ctx(),
      parse('wholesale_decide', { applicationId: 'A1', decision: 'approve', groupId: 'G1' })
    );
    expect(approve.rows.some(r => r.label.en === 'Your note to the applicant')).toBe(false);
    const reject = await t.preview!(
      ctx(),
      parse('wholesale_decide', { applicationId: 'A1', decision: 'reject', note: 'not now' })
    );
    expect(reject.rows.find(r => r.label.en === 'Your note to the applicant')!.after).toBe(
      'not now'
    );
    await t.apply!(
      ctx(),
      parse('wholesale_decide', { applicationId: 'A1', decision: 'reject', note: 'not now' }),
      reject
    );
    expect(m.wholesale.reject).toHaveBeenCalledWith('S1', 'A1', 'not now', 'u1');
  });
  it('barcode_count_set is money and confirm and reports the cost impact', async () => {
    const t = tool('barcode_count_set');
    const d = await t.preview!(
      ctx(),
      parse('barcode_count_set', { lines: [{ productId: 'P1', countedQty: 12 }] })
    );
    const { policy, reasons } = effectivePolicy(t, d);
    expect(policy).toBe('confirm');
    expect(reasons).toContain('money');
  });
  it('duplicate product ids are refused in a count and in an adjustment', async () => {
    await expect(
      tool('barcode_count_set').preview!(
        ctx(),
        parse('barcode_count_set', {
          lines: [
            { productId: 'P1', countedQty: 1 },
            { productId: 'P1', countedQty: 2 },
          ],
        })
      )
    ).rejects.toMatchObject({ code: 'DUPLICATE_PRODUCT' });
    await expect(
      tool('stock_adjustment_create').preview!(
        ctx(),
        parse('stock_adjustment_create', {
          type: 'loss',
          items: [
            { productId: 'P1', newQty: 1 },
            { productId: 'P1', newQty: 2 },
          ],
        })
      )
    ).rejects.toMatchObject({ code: 'DUPLICATE_PRODUCT' });
  });
  it('warehouse_create compares the code case-insensitively (the service uppercases it)', async () => {
    await expect(
      tool('warehouse_create').preview!(
        ctx(),
        parse('warehouse_create', { name: 'x', code: 'cai' })
      )
    ).rejects.toMatchObject({ code: 'CODE_TAKEN' });
  });
  it('shipping_book names the resolved carrier and shows tracking only for a manual one; run books that same carrier', async () => {
    const t = tool('shipping_book');
    const args = parse('shipping_book', { orderId: 'O1', trackingNumber: 'T1' });
    const d = await t.preview!(ctx(), args);
    expect(d.rows.find(r => r.label.en === 'Carrier')!.after).toBe('bosta');
    expect(d.rows.some(r => r.label.en === 'Tracking number')).toBe(false);
    await t.apply!(ctx(), args, d);
    expect(m.ship.create.mock.calls[0][2]).toBe('bosta');
  });
  it('the customer tools are store_admin only; impersonation is refused by the assistant router, not by the tool', () => {
    for (const n of ['customer_erase', 'customer_set_status']) {
      expect(JSON.stringify(tool(n).jsonSchema)).not.toMatch(/impersonat/i);
    }
    // the admin routes use `rejectImpersonated` (customers.routes.ts privacyMiddleware); the assistant path has no such middleware of its own, so the router
    // in front of preview/confirm must carry it for the tool comment "never while impersonating" to stay true
    const routes = readFileSync(
      join(__dirname, '../../apps/api/src/routes/assistant.routes.ts'),
      'utf8'
    );
    expect(routes).toMatch(/rejectImpersonated/);
  });
});

describe('undo round trips through the real engine', () => {
  const tools = () => opsTools();
  let warehouses: Array<{
    isActive: boolean;
    id: string;
    code: string;
    name: string;
    isDefault: boolean;
    updatedAt: string;
    priority: number;
  }>;
  beforeEach(() => {
    warehouses = [
      {
        id: 'W1',
        code: 'CAI',
        name: 'Cairo',
        isDefault: true,
        isActive: true,
        updatedAt: '2026-11-14T10:00:00.000Z',
        priority: 1,
      },
      {
        id: 'W2',
        code: 'ALX',
        name: 'Alex',
        isDefault: false,
        isActive: true,
        updatedAt: '2026-11-14T10:00:00.000Z',
        priority: 1,
      },
    ];
    m.wh.listWarehouses.mockImplementation(async () => warehouses.map(w => ({ ...w })));
    m.wh.getWarehouse.mockImplementation(async (_s: string, id: string) => {
      const w = warehouses.find(x => x.id === id);
      if (!w) throw new Error('Warehouse not found');
      return { ...w };
    });
    m.wh.createWarehouse.mockImplementation(
      async (_s: string, a: { name: string; code: string }) => {
        const w = {
          id: `W${warehouses.length + 1}`,
          code: a.code.toUpperCase(),
          name: a.name,
          isDefault: false,
          isActive: true,
          updatedAt: '2026-11-14T10:00:00.000Z',
          priority: 1,
        };
        warehouses.push(w);
        return w;
      }
    );
    m.wh.updateWarehouse.mockImplementation(
      async (_s: string, id: string, patch: Record<string, unknown>) => {
        if (patch.isDefault === true) for (const w of warehouses) w.isDefault = w.id === id;
        const w = warehouses.find(x => x.id === id);
        if (w) Object.assign(w, patch);
      }
    );
  });
  const rt = (n: string, args: unknown) =>
    applyThenUndo(tools(), tool(n), parse(n, args), roundTripCtx());

  it('making a warehouse the default and undoing gives the old default its flag back (no default is never left)', async () => {
    const r = await rt('warehouse_set_default', { warehouseId: 'W2' });
    expect(r.undo).toBe('undone');
    expect(warehouses.find(w => w.id === 'W1')!.isDefault).toBe(true);
    expect(warehouses.filter(w => w.isDefault)).toHaveLength(1);
  });
  it('an update, a create, a stock adjust and a settings change all undo', async () => {
    expect((await rt('warehouse_update', { warehouseId: 'W2', name: 'Renamed' })).undo).toBe(
      'undone'
    );
    expect((await rt('warehouse_create', { name: 'Third', code: 'TRD' })).undo).toBe('undone');
    expect(
      (await rt('warehouse_stock_adjust', { warehouseId: 'W1', productId: 'P1', delta: 5 })).undo
    ).toBe('undone');
    expect((await rt('customer_intelligence_settings', { hints: true })).undo).toBe('undone');
  });
  it('a confirm-class compensating tool undoes or asks for its own card', async () => {
    let booked = false;
    m.ship.create.mockImplementation(async () => {
      booked = true;
      return { id: 'SH1', status: 'created' };
    });
    m.ship.get.mockImplementation(async () => ({
      shipment: booked ? { id: 'SH1', status: 'created', carrier: 'bosta' } : null,
      orderStatus: 'confirmed',
      canBook: !booked,
      codAmount: 0,
      carriers: [{ code: 'bosta' }],
    }));
    // a count really moves the stock, so the undo's preview sees the counted numbers
    const counted = new Map<string, number>();
    m.count.line.mockImplementation(
      async (_s: string, _id: string, l: { productId: string; countedQty: number }) => {
        counted.set(l.productId, l.countedQty);
      }
    );
    m.count.reconcile.mockImplementation(async () => {
      m.product.inventory = [...counted.values()][0] ?? m.product.inventory;
      return { adjustmentId: 'ADJ2', linesReconciled: 1, zeroVarianceLines: 0 };
    });
    for (const [n, a] of [
      ['shipping_book', { orderId: 'O1' }],
      ['gold_rate_set', { rates: [{ karat: 21, ratePerGramEgp: 4100 }] }],
      ['barcode_count_set', { lines: [{ productId: 'P1', countedQty: 12 }] }],
    ] as const) {
      const r = await rt(n, a);
      expect(['undone', 'needs_confirm'], `${n}: ${r.undo}`).toContain(r.undo);
      if (r.undo === 'needs_confirm') expect(r.card, n).toBeTruthy();
    }
  });
});
