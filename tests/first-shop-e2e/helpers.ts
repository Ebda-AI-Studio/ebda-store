import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const CONTROL = `http://127.0.0.1:${process.env.FIRST_SHOP_CONTROL_PORT || 4944}`;
export const ADMIN = 'https://store.ebda.app';

type Tree = { [k: string]: string | Tree };
const messages = JSON.parse(
  readFileSync(path.resolve(__dirname, '../../apps/admin/src/i18n/messages/ar.json'), 'utf8')
) as Tree;

/** The admin's own Arabic text for a key: the test presses what the merchant reads, and a removed key fails by name. */
export function ar(key: string): string {
  const v = key
    .split('.')
    .reduce<
      string | Tree | undefined
    >((n, k) => (typeof n === 'object' ? n[k] : undefined), messages);
  if (typeof v !== 'string') throw new Error(`no Arabic admin text for ${key}`);
  return v;
}

export interface Mail {
  at: number;
  to: string | string[];
  subject: string;
  html?: string;
  text?: string;
}

const get = async <T>(p: string): Promise<T> => (await fetch(CONTROL + p)).json() as Promise<T>;
export const refusedCalls = () => get<Array<{ method: string; url: string }>>('/refused');

/** Reads or ages rows of the LOCAL D1 (there is no way to move workerd's clock). */
export async function sql<T = Record<string, unknown>>(
  db: 'accounts' | 'platform',
  statement: string,
  params: unknown[] = []
): Promise<T[]> {
  const r = await fetch(`${CONTROL}/sql`, {
    method: 'POST',
    body: JSON.stringify({ db, sql: statement, params }),
  });
  if (!r.ok) throw new Error(await r.text());
  return ((await r.json()) as { results: T[] }).results;
}

/** The newest mail to this address after `since`, as it left the API: rendered, through the real queue. `what` names it when it is missing. */
export async function mailTo(what: string, address: string, since = 0): Promise<Mail> {
  let found: Mail | undefined;
  await expect
    .poll(
      async () => {
        found = (await get<Mail[]>('/mails'))
          .filter(m => m.at >= since && [m.to].flat().includes(address))
          .at(-1);
        return Boolean(found);
      },
      { message: `${what} arrives at ${address}`, timeout: 30_000 }
    )
    .toBe(true);
  return found!;
}

/** Before anything is typed: the api.ebda.app this browser sees is this run's local one. */
export async function assertLocalStack(page: Page): Promise<void> {
  const build = await get<string>('/build');
  const res = await page.goto('https://api.ebda.app/health');
  expect(await res!.text(), 'api.ebda.app is the local stack of this run').toContain(build);
}

export async function person(
  browser: Browser,
  who: 'merchant' | 'shopper',
  viewport: { width: number; height: number }
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    viewport,
    userAgent: `Mozilla/5.0 (first-shop-${who}) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36`,
  });
  const page = await context.newPage();
  await assertLocalStack(page);
  return { context, page };
}
