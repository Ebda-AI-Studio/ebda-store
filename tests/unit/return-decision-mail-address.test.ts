/**
 * The return mails say the store will email its decision, so both go to one address (reviewer 5 on #1788): the one typed at
 * checkout, else the account's. A deleted or suspended account is mailed neither.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { prismaMock, orderDb, emailServiceMock, loggerMock, socketMock, moneyMock, doState } =
  vi.hoisted(() => ({
    moneyMock: { returnCreate: vi.fn(), returnStatus: vi.fn() },
    doState: { money: true },
    prismaMock: {
      order: { findFirst: vi.fn() },
      return: { findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
      orderEvent: { findMany: vi.fn().mockResolvedValue([]) },
    },
    orderDb: {
      order: { findFirst: vi.fn(), findMany: vi.fn() },
      orderItem: { findMany: vi.fn() },
      return: { findMany: vi.fn(), count: vi.fn(), findFirst: vi.fn() },
    },
    emailServiceMock: {
      sendReturnConfirmation: vi.fn().mockResolvedValue(undefined),
      sendReturnStatusUpdate: vi.fn().mockResolvedValue(undefined),
    },
    loggerMock: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
    socketMock: { newReturnNotification: vi.fn(), returnStatusNotification: vi.fn() },
  }));

vi.mock('@ebda/database', () => ({
  prisma: prismaMock,
  runInTenantContext: vi.fn(async (_s: unknown, fn: () => Promise<unknown>) => fn()),
  onClosedTenantTxAccess: vi.fn(),
  Prisma: {},
  ReturnStatus: {},
  ReturnType: {},
  withStore: vi.fn(async () => ({ name: 'Probe' })),
}));
vi.mock('@api/lib/repo-factory', () => ({
  storeDb: vi.fn(async () => orderDb),
  storeMoney: vi.fn(async () => (doState.money ? moneyMock : null)),
}));
vi.mock('@api/lib/customer-directory', () => ({
  customerRow: vi.fn(),
  customerRows: vi.fn(async () => []),
  isLiveCustomer: (c: { status: string; deletedAt: Date | null }) =>
    c.status === 'active' && c.deletedAt === null,
  pickSelected: (u: Record<string, unknown>) => u,
}));
vi.mock('@api/services/email.service', () => ({ EmailService: emailServiceMock }));
vi.mock('@api/services/socket.service', () => ({ socketService: socketMock }));
vi.mock('@api/services/order.service', () => ({ OrderService: {} }));
vi.mock('@api/services/payment-providers/payment.factory', () => ({ PaymentService: {} }));
vi.mock('@api/services/accounting/posting/partial-return-allocation', () => ({
  allocatePartialReturn: vi.fn(),
}));
vi.mock('@api/services/alerts.service', () => ({ sendAlert: vi.fn() }));
vi.mock('@api/lib/logger', () => ({ default: loggerMock }));

import { ReturnService } from '@api/services/return.service';
import { customerRow } from '@api/lib/customer-directory';
import { withDeferredWork } from '@api/lib/after-tenant-commit';

const STORE = '11111111-1111-1111-1111-111111111111';
const ORDER_ID = '33333333-3333-3333-3333-333333333333';

const account = (over: Record<string, unknown> = {}) => ({
  id: 'c1',
  email: 'account@example.com',
  firstName: 'Ann',
  lastName: 'Account',
  language: 'en',
  status: 'active',
  deletedAt: null,
  ...over,
});
const row = (customer: unknown = null) => ({
  id: 'ret-1',
  returnNumber: 'RET-X',
  status: 'approved',
  customerId: 'c1',
  orderId: ORDER_ID,
  items: [],
  order: { orderNumber: 'ORD-1', locale: 'en' },
  customer,
  store: { name: 'Probe' },
});
const typedAt = (email?: string) => ({
  id: ORDER_ID,
  orderNumber: 'ORD-1',
  locale: 'en',
  shippingAddress: { firstName: 'Tess', lastName: 'Typed', ...(email ? { email } : {}) },
});

async function decide(who: ReturnType<typeof account>, typed?: string) {
  vi.mocked(customerRow).mockResolvedValue((doState.money ? who : undefined) as never);
  orderDb.order.findFirst.mockResolvedValue(typedAt(typed));
  orderDb.return.findFirst.mockResolvedValue(row());
  prismaMock.return.update.mockResolvedValue(row(who));
  await withDeferredWork({ storeId: STORE }, () =>
    ReturnService.updateStatus(STORE, 'ret-1', 'approved' as never, 'u1')
  );
  await new Promise(r => setTimeout(r, 0));
  return emailServiceMock.sendReturnStatusUpdate.mock.calls.map(c => c[1].email);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(ReturnService, 'getById').mockResolvedValue({} as never);
});

describe.each([
  ['the store object', true],
  ['Postgres', false],
])('the return decision mail, %s', (_name, onObject) => {
  beforeEach(() => {
    doState.money = onObject;
  });

  it('goes to the address typed at checkout, not the account one', async () => {
    expect(await decide(account(), 'typed@example.com')).toEqual(['typed@example.com']);
  });

  it('still goes out when the account has no email', async () => {
    expect(await decide(account({ email: '' }), 'typed@example.com')).toEqual([
      'typed@example.com',
    ]);
  });

  it('uses the account address when checkout left it blank', async () => {
    expect(await decide(account())).toEqual(['account@example.com']);
  });
});

describe('a deleted or suspended account', () => {
  beforeEach(() => {
    doState.money = true;
  });

  it.each([
    ['deleted', { deletedAt: new Date() }],
    ['suspended', { status: 'suspended' }],
  ])('gets no decision mail (%s)', async (_name, over) => {
    expect(await decide(account(over), 'typed@example.com')).toEqual([]);
  });

  it('gets no confirmation either: a mail that promises a decision mail is not sent', async () => {
    vi.mocked(customerRow).mockResolvedValue(account({ deletedAt: new Date() }) as never);
    orderDb.order.findFirst.mockResolvedValue(typedAt('typed@example.com'));
    orderDb.return.findFirst.mockResolvedValue(row());
    moneyMock.returnCreate.mockResolvedValue({ returnId: 'ret-1' });
    await withDeferredWork({ storeId: STORE }, () =>
      ReturnService.create(STORE, {
        orderId: ORDER_ID,
        customerId: 'c1',
        type: 'return' as never,
        reason: '',
        items: [],
      })
    );
    await new Promise(r => setTimeout(r, 0));
    expect(emailServiceMock.sendReturnConfirmation).not.toHaveBeenCalled();
  });
});
