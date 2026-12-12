// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import en from '../../../../../i18n/messages/en.json';
import ar from '../../../../../i18n/messages/ar.json';
import { ShopifyImportPanel } from './ShopifyImportPanel';
import {
  installEdge,
  jobFixture,
  previewFixture,
  type Handler,
} from '../shopify-import/_lib/network-edge.testutil';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));

const JOBS = '/api/v1/stores/s1/shopify-import';

function ui(locale: 'en' | 'ar' = 'en') {
  return render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : ar}>
      <ShopifyImportPanel storeId="s1" />
    </NextIntlClientProvider>
  );
}

const jobsRoute =
  (jobs = [] as ReturnType<typeof jobFixture>[]): Handler =>
  ({ method, path }) =>
    method === 'GET' && path === JOBS ? { data: { jobs } } : null;

beforeEach(() => push.mockReset());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function paste(address: string) {
  fireEvent.change(screen.getByLabelText(/shop address|عنوان متجرك/), {
    target: { value: address },
  });
  fireEvent.click(screen.getByRole('button', { name: /Look at this shop|شوف المتجر ده/ }));
}

describe('ShopifyImportPanel', () => {
  it('shows what was found before anything is written, then starts only after the ownership tick', async () => {
    const edge = installEdge([
      jobsRoute(),
      ({ method, path }) =>
        method === 'POST' && path === `${JOBS}/preview` ? { data: previewFixture() } : null,
      ({ method, path }) =>
        method === 'POST' && path === JOBS ? { status: 202, data: { jobId: 'job-9' } } : null,
    ]);
    ui();
    await paste('sample.example');

    expect(await screen.findByText('We found Sample Shop')).toBeTruthy();
    expect(screen.getByText('42 products')).toBeTruthy();
    expect(screen.getByText('Prices are in Egyptian pounds.')).toBeTruthy();
    expect(screen.getByText(/Everything we bring over is a draft/)).toBeTruthy();
    // preview wrote nothing: no start call yet
    expect(edge.calls.filter(c => c.method === 'POST' && c.path === JOBS)).toHaveLength(0);

    const start = screen.getByRole('button', { name: 'Start import' });
    expect((start as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/This shop is mine/));
    expect((start as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(start);

    await waitFor(() => expect(push).toHaveBeenCalledWith('/stores/s1/bulk/shopify-import/job-9'));
    const started = edge.calls.find(c => c.method === 'POST' && c.path === JOBS);
    expect(started?.body).toEqual({
      url: 'sample.example',
      ownershipConfirmed: true,
      include: { collections: true, pages: true },
    });
  });

  it('warns that prices are not in EGP and shows sample prices with their own currency', async () => {
    installEdge([
      jobsRoute(),
      ({ method, path }) =>
        method === 'POST' && path === `${JOBS}/preview`
          ? { data: previewFixture({ currency: 'USD', currencyBlocksPublish: true }) }
          : null,
    ]);
    ui();
    await paste('sample.example');
    expect(await screen.findByText(/Prices are in USD\. We do not convert them/)).toBeTruthy();
    expect(screen.getByText('450.00 USD')).toBeTruthy();
  });

  it('says "could not count" instead of showing 0 when the shop gives no count', async () => {
    installEdge([
      jobsRoute(),
      ({ method, path }) =>
        method === 'POST' && path === `${JOBS}/preview`
          ? { data: previewFixture({ productCount: null }) }
          : null,
    ]);
    ui();
    await paste('sample.example');
    expect(await screen.findByText(/could not count the products/)).toBeTruthy();
  });

  it('turns a shop error into a plain sentence with the next step, never the raw code', async () => {
    installEdge([
      jobsRoute(),
      ({ method, path }) =>
        method === 'POST' && path === `${JOBS}/preview`
          ? { status: 422, error: { code: 'SHOPIFY_PASSWORD_PROTECTED' } }
          : null,
    ]);
    ui();
    await paste('sample.example');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/turn the password off/);
    expect(document.body.textContent).not.toMatch(/SHOPIFY_PASSWORD_PROTECTED/);
  });

  it('answers an unknown error code with the generic sentence', async () => {
    installEdge([
      jobsRoute(),
      ({ method, path }) =>
        method === 'POST' && path === `${JOBS}/preview`
          ? { status: 500, error: { code: 'SOMETHING_NEW' } }
          : null,
    ]);
    ui();
    await paste('sample.example');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/Something went wrong on our side/);
    expect(document.body.textContent).not.toMatch(/SOMETHING_NEW/);
  });

  it('offers a way back to the running import, and the busy error links to it', async () => {
    installEdge([
      jobsRoute([jobFixture({ id: 'run-1', status: 'importing' })]),
      ({ method, path }) =>
        method === 'POST' && path === `${JOBS}/preview` ? { data: previewFixture() } : null,
      ({ method, path }) =>
        method === 'POST' && path === JOBS
          ? { status: 429, error: { code: 'SHOPIFY_IMPORT_BUSY' } }
          : null,
    ]);
    ui();
    const link = await screen.findByRole('link', { name: 'See how it is going' });
    expect(link.getAttribute('href')).toBe('/stores/s1/bulk/shopify-import/run-1');

    await paste('sample.example');
    await screen.findByText('We found Sample Shop');
    fireEvent.click(screen.getByLabelText(/This shop is mine/));
    fireEvent.click(screen.getByRole('button', { name: 'Start import' }));
    expect(await screen.findByText(/already have an import running/)).toBeTruthy();
    expect(push).not.toHaveBeenCalled();
  });

  it('keeps the page usable when the list of imports cannot load, and retries', async () => {
    let ok = false;
    installEdge([
      ({ method, path }) =>
        method === 'GET' && path === JOBS
          ? ok
            ? { data: { jobs: [] } }
            : { status: 500, error: { code: 'SERVER_ERROR' } }
          : null,
    ]);
    ui();
    expect(await screen.findByText(/could not load your imports/)).toBeTruthy();
    ok = true;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No imports yet.')).toBeTruthy();
  });

  it('speaks Egyptian Arabic and mirrors', async () => {
    installEdge([
      jobsRoute(),
      ({ method, path }) =>
        method === 'POST' && path === `${JOBS}/preview` ? { data: previewFixture() } : null,
    ]);
    ui('ar');
    await paste('sample.example');
    expect(await screen.findByText('لقينا Sample Shop')).toBeTruthy();
    expect(screen.getByText('42 منتج')).toBeTruthy();
    expect(screen.getByText('الأسعار بالجنيه المصري.')).toBeTruthy();
  });
});
