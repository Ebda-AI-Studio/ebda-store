// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import en from '../../../../../../i18n/messages/en.json';
import ar from '../../../../../../i18n/messages/ar.json';
import Page from './page';
import {
  installEdge,
  itemFixture,
  jobFixture,
  publishFixture,
  type Handler,
} from '../_lib/network-edge.testutil';
import type { Item, Job } from '../_lib/api';

vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 's1', jobId: 'j1' }),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('../../../../../../components/AdminLayout', () => ({
  AdminLayout: ({ title, children }: { title: string; children: ReactNode }) => (
    <main aria-label={title}>{children}</main>
  ),
}));
vi.mock('../../../../../../hooks/useRequireFeature', () => ({
  useRequireFeature: () => ({ gate: null }),
}));

const BASE = '/api/v1/stores/s1/shopify-import/j1';

function ui(locale: 'en' | 'ar' = 'en') {
  return render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : ar}>
      <Page />
    </NextIntlClientProvider>
  );
}

const jobRoute =
  (job: () => Job): Handler =>
  ({ method, path }) =>
    method === 'GET' && path === BASE ? { data: job() } : null;

const itemsRoute =
  (items: Item[]): Handler =>
  ({ method, path }) => {
    if (method !== 'GET' || !path.startsWith(`${BASE}/items`)) return null;
    const kind = /kind=(\w+)/.exec(path)?.[1];
    return { data: { items: items.filter(i => i.kind === kind), nextCursor: null } };
  };

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
beforeEach(() => vi.useRealTimers());

describe('import progress', () => {
  it('shows real progress, says it is safe to close, and stops only after confirmation', async () => {
    let status: Job['status'] = 'importing';
    const edge = installEdge([
      jobRoute(() =>
        jobFixture({
          status,
          counts: { discovered: 10 },
          itemCounts: { created: 4 },
          completedAt: null,
        })
      ),
      itemsRoute([]),
      ({ method, path }) => {
        if (method === 'POST' && path === `${BASE}/cancel`) {
          status = 'cancelled';
          return { data: null };
        }
        return null;
      },
    ]);
    ui();
    expect(await screen.findByText('4 of about 10 products done')).toBeTruthy();
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('4');
    expect(screen.getByText(/You can close this page/)).toBeTruthy();
    expect(screen.getByText(/Everything we bring over is a draft/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Stop the import' }));
    expect(edge.calls.some(c => c.path === `${BASE}/cancel`)).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'No, keep going' }));
    expect(edge.calls.some(c => c.path === `${BASE}/cancel`)).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Stop the import' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, stop' }));
    expect(await screen.findByText('You stopped the import')).toBeTruthy();
    expect(edge.calls.filter(c => c.path === `${BASE}/cancel`)).toHaveLength(1);
  });

  it('does not invent a total when the shop never said how many: indeterminate, counts only what is done', async () => {
    installEdge([
      jobRoute(() =>
        jobFixture({ status: 'importing', counts: { discovered: 0 }, itemCounts: { created: 2 } })
      ),
    ]);
    ui();
    expect(await screen.findByText('2 products done so far')).toBeTruthy();
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBeNull();
  });

  it('keeps polling while running and moves to the result when the job settles', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let status: Job['status'] = 'importing';
    installEdge([
      jobRoute(() => jobFixture({ status, counts: { discovered: 3 } })),
      itemsRoute([itemFixture()]),
    ]);
    ui();
    await screen.findByText('Bringing your products over');
    status = 'review';
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100);
    });
    expect(await screen.findByText('The import is finished')).toBeTruthy();
  });

  it('says the page is out of date after three failed reads, and recovers on retry', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let down = false;
    installEdge([
      ({ method, path }) =>
        method === 'GET' && path === BASE
          ? down
            ? { status: 500, error: { code: 'SERVER_ERROR' } }
            : { data: jobFixture({ status: 'importing', counts: { discovered: 9 } }) }
          : null,
    ]);
    ui();
    await screen.findByText(/of about 9 products done/);
    down = true;
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3100);
      });
    }
    expect(await screen.findByText(/We lost the connection/)).toBeTruthy();
    down = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText(/We lost the connection/)).toBeNull());
  });

  it('shows a plain error with a retry when the import cannot be loaded at all', async () => {
    installEdge([
      ({ method, path }) =>
        method === 'GET' && path === BASE ? { status: 404, error: { code: 'NOT_FOUND' } } : null,
    ]);
    ui();
    expect(await screen.findByText(/cannot find this import/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/NOT_FOUND/);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});

describe('import result', () => {
  const products = () => [
    itemFixture({ title: 'Linen shirt' }),
    itemFixture({ title: 'Canvas bag', flags: ['IMAGE_FAILED'] }),
    itemFixture({ title: 'Half-saved coat', flags: ['INCOMPLETE_IMPORT'] }),
    itemFixture({
      title: 'Free sample',
      status: 'skipped',
      reasonCode: 'PRICE_REQUIRED',
      entityId: null,
    }),
    itemFixture({
      title: 'Odd hat',
      status: 'failed',
      reasonCode: 'stamp:12:3:4.5.6',
      entityId: null,
    }),
    itemFixture({ title: 'No price coat', flags: ['ZERO_PRICE'] }),
  ];

  it('lists skipped products with the reason, failed photos and unfinished drafts, and hides internal codes', async () => {
    installEdge([
      jobRoute(() =>
        jobFixture({
          counts: { discovered: 6, created: 4, skipped: 1, failed: 1 },
          itemCounts: { created: 4, skipped: 1, failed: 1 },
        })
      ),
      itemsRoute([
        ...products(),
        itemFixture({ kind: 'collection', title: 'Summer' }),
        itemFixture({ kind: 'page', title: 'About' }),
      ]),
    ]);
    ui();
    expect(await screen.findByText('The import is finished')).toBeTruthy();
    expect(await screen.findByText('Skipped products')).toBeTruthy();
    expect(screen.getByText('It has no price.')).toBeTruthy();
    expect(screen.getByText('Products where some photos did not copy')).toBeTruthy();
    expect(screen.getByText('Drafts to finish by hand')).toBeTruthy();
    expect(screen.getByText('Half-saved coat')).toBeTruthy();
    expect(screen.getByText('Products with a price of 0')).toBeTruthy();
    expect(screen.getByText('1 collection added')).toBeTruthy();
    expect(screen.getByText('1 page added')).toBeTruthy();
    expect(screen.getByText('We could not bring it over.')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/stamp:|PRICE_REQUIRED/);
    // leads with what to do next: stock first
    expect(screen.getByText(/Enter the stock of 3 products/)).toBeTruthy();
  });

  it('says the import stopped early with the reason and what to do, and keeps the drafts', async () => {
    installEdge([
      jobRoute(() =>
        jobFixture({ status: 'review', errorCode: 'STORAGE_FULL', counts: { created: 3 } })
      ),
      itemsRoute(products()),
    ]);
    ui();
    expect(await screen.findByText(/photo storage is full/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/STORAGE_FULL/);
    expect(screen.getByRole('button', { name: /Publish \d+ products?/ })).toBeTruthy();
  });

  it('publishes all after saying how many become visible; unfinished and zero-price drafts are not counted', async () => {
    const edge = installEdge([
      jobRoute(() => jobFixture()),
      itemsRoute(products()),
      ({ method, path }) =>
        method === 'POST' && path === `${BASE}/publish`
          ? { data: publishFixture({ published: 2 }) }
          : null,
    ]);
    ui();
    // created 4 products + zero price + unfinished: two can go live (shirt, bag)
    expect(await screen.findByText(/2 products will become visible to shoppers/)).toBeTruthy();
    expect(edge.calls.some(c => c.path === `${BASE}/publish`)).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Publish 2 products' }));
    expect(await screen.findByText('2 products are now visible to shoppers')).toBeTruthy();
    expect(edge.calls.find(c => c.path === `${BASE}/publish`)?.body).toEqual({});
  });

  it('holds publish until the prices are confirmed when they were not in EGP', async () => {
    const edge = installEdge([
      jobRoute(() => jobFixture({ sourceCurrency: 'USD' })),
      itemsRoute(products()),
      ({ method, path }) =>
        method === 'POST' && path === `${BASE}/publish` ? { data: publishFixture() } : null,
    ]);
    ui();
    const button = await screen.findByRole('button', { name: /Publish 2 products/ });
    expect(screen.getByText(/prices were read in USD/)).toBeTruthy();
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/I checked the prices/));
    expect((button as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(button);
    await waitFor(() => expect(edge.calls.some(c => c.path === `${BASE}/publish`)).toBe(true));
    expect(edge.calls.find(c => c.path === `${BASE}/publish`)?.body).toEqual({
      acknowledgeCurrency: true,
    });
  });

  it('asks before publishing products with no stock, then sends the confirmation', async () => {
    const edge = installEdge([
      jobRoute(() => jobFixture()),
      itemsRoute(products()),
      ({ method, path, body }) => {
        if (method !== 'POST' || path !== `${BASE}/publish`) return null;
        return (body as { acknowledgeStock?: boolean }).acknowledgeStock
          ? { data: publishFixture({ published: 2 }) }
          : { status: 409, error: { code: 'STOCK_NOT_ENTERED', details: { count: 2 } } };
      },
    ]);
    ui();
    fireEvent.click(await screen.findByRole('button', { name: 'Publish 2 products' }));
    expect(await screen.findByText(/2 products have no stock entered/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/STOCK_NOT_ENTERED/);
    fireEvent.click(screen.getByRole('button', { name: 'Publish anyway' }));
    expect(await screen.findByText('2 products are now visible to shoppers')).toBeTruthy();
    const bodies = edge.calls.filter(c => c.path === `${BASE}/publish`).map(c => c.body);
    expect(bodies).toEqual([{}, { acknowledgeStock: true }]);
  });

  it('publishes only the chosen products', async () => {
    const list = products();
    const edge = installEdge([
      jobRoute(() => jobFixture()),
      itemsRoute(list),
      ({ method, path }) =>
        method === 'POST' && path === `${BASE}/publish`
          ? { data: publishFixture({ published: 1 }) }
          : null,
    ]);
    ui();
    fireEvent.click(await screen.findByLabelText('Only the products I choose'));
    expect(screen.getByText('Choose at least one product.')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Linen shirt'));
    fireEvent.click(screen.getByRole('button', { name: 'Publish 1 product' }));
    expect(await screen.findByText('1 product is now visible to shoppers')).toBeTruthy();
    expect(edge.calls.find(c => c.path === `${BASE}/publish`)?.body).toEqual({
      itemIds: [list[0].id],
    });
  });

  it('stops asking the server when a call publishes nothing (zero-price drafts come back every time)', async () => {
    const edge = installEdge([
      jobRoute(() => jobFixture()),
      itemsRoute(products()),
      ({ method, path }) =>
        method === 'POST' && path === `${BASE}/publish`
          ? { data: publishFixture({ published: 0, remaining: 1 }) }
          : null,
    ]);
    ui();
    fireEvent.click(await screen.findByRole('button', { name: 'Publish 2 products' }));
    expect(await screen.findByText('Nothing was published')).toBeTruthy();
    expect(edge.calls.filter(c => c.path === `${BASE}/publish`)).toHaveLength(1);
  });

  it('keeps going while the server says more remain', async () => {
    let call = 0;
    const edge = installEdge([
      jobRoute(() => jobFixture()),
      itemsRoute(products()),
      ({ method, path }) => {
        if (method !== 'POST' || path !== `${BASE}/publish`) return null;
        call += 1;
        return {
          data:
            call === 1
              ? publishFixture({ published: 400, remaining: 100 })
              : publishFixture({ published: 100 }),
        };
      },
    ]);
    ui();
    fireEvent.click(await screen.findByRole('button', { name: 'Publish 2 products' }));
    expect(await screen.findByText('500 products are now visible to shoppers')).toBeTruthy();
    expect(edge.calls.filter(c => c.path === `${BASE}/publish`)).toHaveLength(2);
  });

  it('shows a plain sentence when publishing is refused, and the draft notice stays true', async () => {
    installEdge([
      jobRoute(() => jobFixture()),
      itemsRoute(products()),
      ({ method, path }) =>
        method === 'POST' && path === `${BASE}/publish`
          ? { status: 409, error: { code: 'IMPORT_NOT_READY' } }
          : null,
    ]);
    ui();
    fireEvent.click(await screen.findByRole('button', { name: 'Publish 2 products' }));
    expect(await screen.findByText(/still running\. Wait until it finishes/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/IMPORT_NOT_READY/);
  });

  it('shows a published import without offering to publish again', async () => {
    installEdge([jobRoute(() => jobFixture({ status: 'done' })), itemsRoute(products())]);
    ui();
    expect(await screen.findByText('Your products are published')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Publish/ })).toBeNull();
  });

  it('a pick, an unfinished draft and an already published one together: only the clean draft is offered and sent, the rest are explained', async () => {
    const list = [
      itemFixture({ title: 'Clean tee' }),
      itemFixture({ title: 'Unfinished coat', flags: ['KEPT_CHANGED', 'INCOMPLETE_IMPORT'] }),
      itemFixture({ title: 'Live hat', flags: ['PUBLISHED'] }),
      itemFixture({ kind: 'collection', title: 'Summer', flags: ['INCOMPLETE_IMPORT'] }),
      itemFixture({
        kind: 'collection',
        title: 'Sale',
        status: 'skipped',
        reasonCode: 'ALREADY_IMPORTED',
        entityId: null,
      }),
      itemFixture({ kind: 'page', title: 'About', flags: ['INCOMPLETE_IMPORT'] }),
      itemFixture({
        kind: 'page',
        title: 'Shipping',
        status: 'skipped',
        reasonCode: 'ALREADY_IMPORTED',
        entityId: null,
      }),
    ];
    const edge = installEdge([
      jobRoute(() => jobFixture({ sourceCurrency: 'USD' })),
      itemsRoute(list),
      ({ method, path }) =>
        method === 'POST' && path === `${BASE}/publish`
          ? {
              data: publishFixture({
                published: 1,
                incomplete: 1,
                incompleteCollections: 1,
                incompletePages: 1,
                refused: ['x: not confirmed'],
              }),
            }
          : null,
    ]);
    ui();
    // the result says what was left alone
    expect(await screen.findByText(/1 product is already published/)).toBeTruthy();
    expect(screen.getByText(/1 collection was already in your store/)).toBeTruthy();
    expect(screen.getByText(/1 page was already in your store/)).toBeTruthy();
    expect(screen.getByText(/1 collection was kept hidden/)).toBeTruthy();
    expect(screen.getByText(/1 page was kept hidden/)).toBeTruthy();
    // before the tick: confirming covers the whole import, and only this import is held
    expect(screen.getByText(/covers every product of this import/)).toBeTruthy();
    expect(screen.getByText(/only the products of this import are held back/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/I checked the prices/));
    fireEvent.click(screen.getByLabelText('Only the products I choose'));
    // only the clean draft can be picked: not the unfinished one, not the published one
    expect(screen.getByLabelText('Clean tee')).toBeTruthy();
    expect(screen.queryByLabelText('Unfinished coat')).toBeNull();
    expect(screen.queryByLabelText('Live hat')).toBeNull();
    fireEvent.click(screen.getByLabelText('Clean tee'));
    expect(
      screen.getByText(/Collections and pages stay hidden until you publish all/)
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Publish 1 product' }));
    expect(await screen.findByText('1 product is now visible to shoppers')).toBeTruthy();
    expect(edge.calls.find(c => c.path === `${BASE}/publish`)?.body).toEqual({
      acknowledgeCurrency: true,
      itemIds: [list[0].id],
    });
    expect(screen.getByText(/1 product was not published/)).toBeTruthy();
    expect(screen.getByText(/1 unfinished draft was kept back/)).toBeTruthy();
    expect(screen.getByText(/1 unfinished collection was kept hidden/)).toBeTruthy();
    expect(screen.getByText(/1 unfinished page was kept hidden/)).toBeTruthy();
  });

  it('says in Egyptian Arabic that the price confirmation covers the whole import, before the tick', async () => {
    installEdge([jobRoute(() => jobFixture({ sourceCurrency: 'USD' })), itemsRoute(products())]);
    ui('ar');
    expect(await screen.findByText(/التأكيد بيشمل كل منتجات الاستيراد ده/)).toBeTruthy();
    expect(screen.getByText(/منتجات الاستيراد ده بس هي اللي بتتمسك/)).toBeTruthy();
  });

  it('undoes an import only after a second press, then says what was deleted and what was kept (row 1058)', async () => {
    let items = [
      itemFixture({ title: 'Linen shirt' }),
      itemFixture({ title: 'Sold bag' }),
      itemFixture({ kind: 'collection', title: 'Summer' }),
    ];
    let counts: Record<string, number> = { created: 2 };
    const edge = installEdge([
      jobRoute(() => jobFixture({ itemCounts: counts })),
      ({ method, path }) => itemsRoute(items)({ method, path, body: undefined }),
      ({ method, path }) => {
        if (method !== 'POST' || path !== `${BASE}/undo`) return null;
        const kept = {
          itemId: items[1].id,
          kind: 'product',
          title: 'Sold bag',
          reason: 'SOLD' as const,
        };
        // the server deletes products only: the collection keeps its row and its claim
        items = items.map(i => (i.title === 'Linen shirt' ? { ...i, status: 'undone' } : i));
        counts = { created: 1, undone: 1 };
        const hidden = (itemId: string, kind: string, title: string) => ({
          itemId,
          kind,
          title,
          reason: 'HIDDEN' as const,
        });
        return {
          data: {
            products: 1,
            kept: [
              kept,
              hidden(items[2].id, 'collection', 'Summer'),
              hidden('g', 'page', 'About us'),
            ],
          },
        };
      },
    ]);
    const undoCalls = () => edge.calls.filter(c => c.path === `${BASE}/undo`);
    ui();
    fireEvent.click(await screen.findByRole('button', { name: 'Undo the import' }));
    expect(screen.getByRole('alertdialog').textContent).toMatch(
      /restore them from this page for 30 days.*We keep any product you published.*Collections and pages are not deleted/
    );
    fireEvent.click(screen.getByRole('button', { name: 'No, keep them' }));
    expect(undoCalls()).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Undo the import' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete them' }));
    expect(await screen.findByText('The import was undone')).toBeTruthy();
    expect(undoCalls()).toHaveLength(1);
    expect(screen.getByText('1 draft product deleted')).toBeTruthy();
    expect(screen.getByText('1 product was kept because it is in an order')).toBeTruthy();
    // what stayed hidden, by name, and why
    expect(screen.getByText('1 collection stayed hidden')).toBeTruthy();
    expect(screen.getByText('Summer')).toBeTruthy();
    expect(screen.getByText('1 page stayed hidden')).toBeTruthy();
    expect(screen.getByText('About us')).toBeTruthy();
    expect(
      screen.getByText(/never deletes collections or pages.*import this shop again/)
    ).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Publish 1 product' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Undo the import' })).toBeNull();
  });

  it('names a draft the undo could not be sure about, and why it stayed', async () => {
    const items = [itemFixture({ title: 'Linen shirt' })];
    installEdge([
      jobRoute(() => jobFixture()),
      ({ method, path }) => itemsRoute(items)({ method, path, body: undefined }),
      ({ method, path }) =>
        method === 'POST' && path === `${BASE}/undo`
          ? {
              data: {
                products: 0,
                kept: [
                  { itemId: items[0].id, kind: 'product', title: 'Old draft', reason: 'UNSURE' },
                ],
              },
            }
          : null,
    ]);
    ui();
    fireEvent.click(await screen.findByRole('button', { name: 'Undo the import' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete them' }));
    expect(
      await screen.findByText('1 product was kept because we cannot tell whether you changed it')
    ).toBeTruthy();
    expect(screen.getByText('Old draft')).toBeTruthy();
  });

  it('lists what the undo removed and restores one, saying why when it cannot', async () => {
    let removed = [
      { itemId: 'r1', title: 'Linen shirt' },
      { itemId: 'r2', title: 'Wool hat' },
    ];
    let refuse = true;
    const edge = installEdge([
      jobRoute(() => jobFixture({ itemCounts: { undone: removed.length } })),
      ({ method, path }) => itemsRoute([])({ method, path, body: undefined }),
      ({ method, path }) =>
        method === 'GET' && path === `${BASE}/removed`
          ? { data: { items: removed, total: removed.length } }
          : null,
      ({ method, path, body }) => {
        if (method !== 'POST' || path !== `${BASE}/restore`) return null;
        if (refuse)
          return {
            status: 409,
            error: { code: 'SKU_TAKEN', details: { messageEn: 'Change that SKU first.' } },
          };
        removed = removed.filter(r => r.itemId !== (body as { itemId: string }).itemId);
        return { data: { restored: true } };
      },
    ]);
    ui();
    fireEvent.click(await screen.findByRole('button', { name: 'Restore Linen shirt' }));
    expect(await screen.findByText('Change that SKU first.')).toBeTruthy();
    refuse = false;
    fireEvent.click(screen.getByRole('button', { name: 'Restore Linen shirt' }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Restore Linen shirt' })).toBeNull()
    );
    expect(screen.getByRole('button', { name: 'Restore Wool hat' })).toBeTruthy();
    expect(edge.calls.filter(c => c.path === `${BASE}/restore`).map(c => c.body)).toEqual([
      { itemId: 'r1' },
      { itemId: 'r1' },
    ]);
  });

  it('a refused undo says so in plain words and can be tried again', async () => {
    installEdge([
      jobRoute(() => jobFixture()),
      itemsRoute(products()),
      ({ method, path }) =>
        method === 'POST' && path === `${BASE}/undo`
          ? { status: 500, error: { code: 'INTERNAL_ERROR' } }
          : null,
    ]);
    ui();
    fireEvent.click(await screen.findByRole('button', { name: 'Undo the import' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete them' }));
    expect(await screen.findByText(/Something went wrong on our side/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Undo the import' })).toBeTruthy();
  });

  it('offers no undo when everything the import made is already published', async () => {
    installEdge([
      jobRoute(() => jobFixture({ status: 'done' })),
      itemsRoute([itemFixture({ title: 'Live hat', flags: ['PUBLISHED'] })]),
    ]);
    ui();
    expect(await screen.findByText(/1 product is already published/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Undo the import' })).toBeNull();
  });

  it('offers no second undo when only the hidden collections and pages are left', async () => {
    installEdge([
      jobRoute(() => jobFixture({ itemCounts: { undone: 1 } })),
      itemsRoute([
        itemFixture({ title: 'Linen shirt', status: 'undone' }),
        itemFixture({ kind: 'collection', title: 'Summer' }),
      ]),
    ]);
    ui();
    expect(await screen.findByText('The products this import added were deleted.')).toBeTruthy();
    expect(await screen.findByText(/nothing to publish yet/)).toBeTruthy(); // the lists are read
    expect(screen.queryByRole('button', { name: 'Undo the import' })).toBeNull();
  });

  it('renders the result in Egyptian Arabic', async () => {
    installEdge([jobRoute(() => jobFixture()), itemsRoute(products())]);
    ui('ar');
    expect(await screen.findByText('الاستيراد خلص')).toBeTruthy();
    expect(await screen.findByText('منتجات سعرها صفر')).toBeTruthy();
  });
});
