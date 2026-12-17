// @vitest-environment jsdom
/**
 * Self-serve stepper (SP5 task 2): signup -> ... -> live. The API is mocked;
 * what is pinned is the UI contract: availability feedback (local reserved
 * check, live taken check), the request bodies each step sends (piastres, status
 * active, COD on by default), the resume rules, and the unverified gate.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { builtLooks } from '@ebda/shared';

const { apiGet, apiPost, apiPut, replace } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
  replace: vi.fn(),
}));
vi.mock('../../../lib/api', () => ({ apiGet, apiPost, apiPut, adminUiLocale: () => 'en' }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace, push: vi.fn() }) }));
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('../../../components/ImageUpload', () => ({
  ImageUpload: ({ onUpload, label }: { onUpload: (u: string) => void; label?: string }) => (
    <button type="button" onClick={() => onUpload('https://cdn.test/p.jpg')}>
      {label}
    </button>
  ),
}));
vi.mock('@/i18n/useT', () => {
  const useT = (ns?: string) => (key: string, vars?: Record<string, unknown>) =>
    `${ns ? `${ns}.` : ''}${key}${vars ? `:${JSON.stringify(vars)}` : ''}`;
  return { useT };
});

vi.mock('@/components/EnableOrderAlertsButton', () => ({ EnableOrderAlertsButton: () => null }));

import { OnboardingFlow } from './OnboardingFlow';
import { billingFixture } from '../../../components/billing/fixtures';

const verifiedNoStore = {
  user: { email: 'mona@x.com', name: 'Mona', emailVerified: true },
  store: null,
  productCount: 0,
  codEnabled: false,
  delivery: { mode: 'none' },
};
/** The payment step also asks what delivery costs; a store cannot be published without an answer. */
const answerFreeDelivery = () =>
  fireEvent.click(screen.getByRole('radio', { name: 'onboarding.flow.payment.delivery.free' }));
const inactiveStore = {
  id: 's1',
  name: 'My shop',
  slug: 'my-shop',
  status: 'inactive',
  template: 'qamar',
  look: null,
  host: 'my-shop.ebda.app',
  url: 'https://my-shop.ebda.app',
  planCode: 'free',
};

/** The picker offers only built looks and opens on the first built template: pick the first built look. */
const BUILT = builtLooks()[0]!;

function mockState(state: unknown) {
  apiGet.mockImplementation(async (url: string) => {
    if (url === '/api/v1/onboarding/state') return { data: state, error: null };
    if (url.startsWith('/api/v1/onboarding/slug-check')) {
      const slug = new URL(url, 'http://x').searchParams.get('slug')!;
      return slug === 'taken-one'
        ? {
            data: { available: false, slug, host: `${slug}.ebda.app`, reason: 'SLUG_TAKEN' },
            error: null,
          }
        : { data: { available: true, slug, host: `${slug}.ebda.app` }, error: null };
    }
    return { data: null, error: { code: 'X', message: 'x', status: 500 } };
  });
}

// CI's jsdom has a working localStorage and some local origins have none: give
// every run the same Map-backed storage so both behave like CI.
if (
  !(() => {
    try {
      return !!window.localStorage;
    } catch {
      return false;
    }
  })()
) {
  const mem = new Map<string, string>();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, String(v)),
      removeItem: (k: string) => void mem.delete(k),
      clear: () => mem.clear(),
    },
  });
}

beforeEach(() => {
  // The plan step persists the choice (ebda.signup.plan); a jsdom with a real
  // localStorage (CI) would otherwise carry one test's plan into the next.
  try {
    window.localStorage?.removeItem('ebda.signup.plan');
  } catch {
    /* no storage in this environment */
  }
  apiPost.mockResolvedValue({ data: {}, error: null });
  apiPut.mockResolvedValue({ data: {}, error: null });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

/** A visitor with no store starts at the store step (B2.1: store -> look -> product -> payment -> plan -> launch). */
async function toStoreStep() {
  return screen.findByLabelText('onboarding.flow.store.name');
}

const primary = () =>
  screen.getByRole('button', { name: 'onboarding.flow.next' }) as HTMLButtonElement;
/** The store step's Continue is enabled once the link check says free. */
async function waitCreatable() {
  await waitFor(() => expect(primary().disabled).toBe(false), { timeout: 2000 });
  return primary();
}

const slugChecks = () =>
  apiGet.mock.calls.filter(c => String(c[0]).startsWith('/api/v1/onboarding/slug-check'));

describe('onboarding stepper', () => {
  it('shows the verify gate (and nothing else) for an unverified account', async () => {
    mockState({ ...verifiedNoStore, user: { ...verifiedNoStore.user, emailVerified: false } });
    render(<OnboardingFlow />);
    expect(await screen.findByText('onboarding.flow.verifyGate.title')).toBeTruthy();
    expect(screen.queryByLabelText('onboarding.flow.store.name')).toBeNull();
  });

  it('sends an already-live store to its dashboard', async () => {
    mockState({ ...verifiedNoStore, store: { ...inactiveStore, status: 'active' } });
    render(<OnboardingFlow />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/stores/s1'));
  });

  it('resumes at the template step when a store already exists', async () => {
    mockState({ ...verifiedNoStore, store: inactiveStore });
    render(<OnboardingFlow />);
    expect(await screen.findByText('onboarding.flow.template.title')).toBeTruthy();
  });

  it('resumes at the look whatever the billing state: the plan + billing half comes later, before launch', async () => {
    for (const billing of [
      billingFixture(),
      billingFixture({ hasPaymentMethod: true, billingMethod: 'card' }),
      billingFixture({ billingMethod: 'instapay' }),
    ]) {
      mockState({ ...verifiedNoStore, store: inactiveStore, billing });
      render(<OnboardingFlow />);
      expect(await screen.findByText('onboarding.flow.template.title')).toBeTruthy();
      cleanup();
    }
  });

  it('resumes at the first unfinished step in the new order, from the persisted state', async () => {
    const done = { ...inactiveStore, look: BUILT.id };
    const paid = billingFixture({ hasPaymentMethod: true, billingMethod: 'card' });
    const cases: [string, Record<string, unknown>, string][] = [
      ['fresh store', { store: inactiveStore, productCount: 0, codEnabled: true }, 'template'],
      ['look picked, no product', { store: done, productCount: 0, codEnabled: true }, 'product'],
      ['product, no payment', { store: done, productCount: 1, codEnabled: false }, 'payment'],
      [
        'a draft from before the delivery question',
        { store: done, productCount: 1, codEnabled: true, billing: paid },
        'payment',
      ],
      [
        // this page live before the API that answers `delivery`, or that API rolled back
        'an API that does not know the delivery question',
        { store: done, productCount: 1, codEnabled: true, billing: paid, delivery: undefined },
        'payment',
      ],
      [
        'all but billing',
        {
          store: done,
          productCount: 1,
          codEnabled: true,
          delivery: { mode: 'one_price', feeMinor: 6000 },
          billing: billingFixture(),
        },
        'plan',
      ],
      [
        'everything done',
        {
          store: done,
          productCount: 1,
          codEnabled: true,
          delivery: { mode: 'free' },
          billing: paid,
        },
        'live',
      ],
    ];
    for (const [, state, step] of cases) {
      mockState({ ...verifiedNoStore, ...state });
      render(<OnboardingFlow />);
      expect(await screen.findByText(`onboarding.flow.${step}.title`)).toBeTruthy();
      cleanup();
    }
  });

  it('the hosted card-save return (?card=return) lands on the plan step so the card is confirmed', async () => {
    window.history.replaceState(null, '', '/onboarding?card=return');
    try {
      mockState({ ...verifiedNoStore, store: inactiveStore, billing: billingFixture() });
      render(<OnboardingFlow />);
      expect(await screen.findByText('onboarding.flow.plan.title')).toBeTruthy();
      expect(screen.getByText('onboarding.flow.billing.title')).toBeTruthy();
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  it('starts a visitor with no store at the store step and sends a plan carried from signup with the store', async () => {
    mockState(verifiedNoStore);
    window.localStorage.setItem(
      'ebda.signup.plan',
      JSON.stringify({ planCode: 'business', interval: 'yearly' })
    );
    apiPost.mockResolvedValueOnce({ data: { store: inactiveStore }, error: null });
    render(<OnboardingFlow />);
    fireEvent.change(await toStoreStep(), { target: { value: 'My Shop' } });
    fireEvent.click(await waitCreatable());
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/api/v1/onboarding/store', {
        name: 'My Shop',
        slug: 'my-shop',
        language: 'en',
        plan: { planCode: 'business', interval: 'yearly' },
      })
    );
    // Created -> the look (store first, then look).
    expect(await screen.findByText('onboarding.flow.template.title')).toBeTruthy();
  });

  it('suggests an address from the name, checks availability live, and shows <slug>.ebda.app', async () => {
    mockState(verifiedNoStore);
    render(<OnboardingFlow />);
    const name = await toStoreStep();
    fireEvent.change(name, { target: { value: 'My Shop' } });
    // The link follows the name after the 300 ms debounce, then exactly one check runs for the settled value.
    await waitFor(() =>
      expect((screen.getByLabelText('onboarding.flow.store.slug') as HTMLInputElement).value).toBe(
        'my-shop'
      )
    );
    expect(
      await screen.findByText('onboarding.flow.store.available', {}, { timeout: 2000 })
    ).toBeTruthy();
    expect(slugChecks()).toHaveLength(1);
    expect(primary().disabled).toBe(false);
  });

  it('refuses a reserved address locally, without calling the API, and blocks create', async () => {
    mockState(verifiedNoStore);
    render(<OnboardingFlow />);
    fireEvent.change(await toStoreStep(), {
      target: { value: 'Anything' },
    });
    fireEvent.change(screen.getByLabelText('onboarding.flow.store.slug'), {
      target: { value: 'app' },
    });
    expect(await screen.findByText('onboarding.flow.store.reserved')).toBeTruthy();
    await new Promise(r => setTimeout(r, 600));
    expect(slugChecks()).toHaveLength(0);
    expect(primary().disabled).toBe(true);
  });

  it('shows "taken" from the live check and does not create', async () => {
    mockState(verifiedNoStore);
    render(<OnboardingFlow />);
    fireEvent.change(await toStoreStep(), {
      target: { value: 'Taken One' },
    });
    // a taken address now comes with "try one of these" suggestions, so the line says takenTry
    expect(
      await screen.findByText('onboarding.flow.store.takenTry', {}, { timeout: 2000 })
    ).toBeTruthy();
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('creates the store (Arabic-first language from dir) and advances look -> product -> payment', async () => {
    mockState(verifiedNoStore);
    apiPost.mockResolvedValueOnce({ data: { store: inactiveStore }, error: null });
    document.documentElement.dir = 'rtl';
    render(<OnboardingFlow />);
    fireEvent.change(await toStoreStep(), { target: { value: 'My Shop' } });
    fireEvent.click(await waitCreatable());
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/api/v1/onboarding/store', {
        name: 'My Shop',
        slug: 'my-shop',
        language: 'ar',
        plan: { planCode: 'growth', interval: 'monthly' },
      })
    );
    expect(await screen.findByText('onboarding.flow.template.title')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.next' }));
    await screen.findByText('onboarding.flow.product.title');
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.product.later' }));
    await screen.findByText('onboarding.flow.payment.title');
    expect(
      screen
        .getByRole('switch', { name: 'onboarding.flow.payment.cod' })
        .getAttribute('aria-checked')
    ).toBe('true');
    document.documentElement.dir = '';
  });

  it('a click on Next while the address check runs is kept: the button is busy, one store is made when the check says free', async () => {
    mockState(verifiedNoStore);
    // hold the address check open so the click lands while it runs
    let answer: (v: unknown) => void = () => undefined;
    const base = apiGet.getMockImplementation()!;
    apiGet.mockImplementation((url: string) =>
      url.startsWith('/api/v1/onboarding/slug-check')
        ? new Promise(resolve => {
            answer = resolve;
          })
        : base(url)
    );
    apiPost.mockResolvedValueOnce({ data: { store: inactiveStore }, error: null });
    render(<OnboardingFlow />);
    fireEvent.change(await toStoreStep(), { target: { value: 'My Shop' } });
    await waitFor(() => expect(slugChecks()).toHaveLength(1), { timeout: 2000 });
    // the check is in flight: the button is not dead, and a double click is still one click
    expect(primary().disabled).toBe(false);
    fireEvent.click(primary());
    fireEvent.click(primary());
    expect(apiPost).not.toHaveBeenCalled();
    expect(primary().getAttribute('aria-busy')).toBe('true');
    answer({ data: { available: true, slug: 'my-shop', host: 'my-shop.ebda.app' }, error: null });
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1));
    expect(apiPost).toHaveBeenCalledWith(
      '/api/v1/onboarding/store',
      expect.objectContaining({ name: 'My Shop', slug: 'my-shop' })
    );
    expect(await screen.findByText('onboarding.flow.template.title')).toBeTruthy();
    expect(apiPost).toHaveBeenCalledTimes(1);
  });

  it('a click kept while the check runs is dropped when the check says the address is taken', async () => {
    mockState(verifiedNoStore);
    let answer: (v: unknown) => void = () => undefined;
    const base = apiGet.getMockImplementation()!;
    apiGet.mockImplementation((url: string) =>
      url.startsWith('/api/v1/onboarding/slug-check')
        ? new Promise(resolve => {
            answer = resolve;
          })
        : base(url)
    );
    render(<OnboardingFlow />);
    fireEvent.change(await toStoreStep(), { target: { value: 'Taken One' } });
    await waitFor(() => expect(slugChecks()).toHaveLength(1), { timeout: 2000 });
    fireEvent.click(primary());
    answer({
      data: {
        available: false,
        slug: 'taken-one',
        host: 'taken-one.ebda.app',
        reason: 'SLUG_TAKEN',
      },
      error: null,
    });
    expect(
      await screen.findByText('onboarding.flow.store.takenTry', {}, { timeout: 2000 })
    ).toBeTruthy();
    expect(apiPost).not.toHaveBeenCalled();
    expect(primary().getAttribute('aria-busy')).not.toBe('true');
  });

  it('walks look -> product -> payment -> plan -> launch with the right requests', async () => {
    mockState({ ...verifiedNoStore, store: inactiveStore, codEnabled: true });
    apiPost.mockImplementation(async (url: string) =>
      url.endsWith('/go-live')
        ? {
            data: {
              store: {
                id: 's1',
                name: 'My shop',
                host: 'my-shop.ebda.app',
                url: 'https://my-shop.ebda.app',
              },
            },
            error: null,
          }
        : { data: {}, error: null }
    );
    render(<OnboardingFlow />);

    // Look: pick a built look -> PUT /look (design reset: a brand-new store), then next.
    await screen.findByText('onboarding.flow.template.title');
    fireEvent.click(screen.getByRole('radio', { name: new RegExp(BUILT.name.en) }));
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.next' }));
    await waitFor(() =>
      expect(apiPut).toHaveBeenCalledWith('/api/v1/stores/s1/look', {
        lookId: BUILT.id,
        design: 'reset',
      })
    );

    // Product: price entered in EGP is sent in piastres, active, with the photo.
    await screen.findByText('onboarding.flow.product.title');
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.product.photo' }));
    fireEvent.change(screen.getByLabelText('onboarding.flow.product.name'), {
      target: { value: 'Scarf' },
    });
    fireEvent.change(screen.getByLabelText('onboarding.flow.product.price'), {
      target: { value: '250.50' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.product.add' }));
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/api/v1/stores/s1/products', {
        name: 'Scarf',
        // the one name field is typed in the admin's language (Ruling NAME-PAIR-1)
        sourceLang: 'en',
        price: 25050,
        status: 'active',
        inventory: 10,
        images: [{ url: 'https://cdn.test/p.jpg' }],
      })
    );
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'onboarding.flow.next' }) as HTMLButtonElement).disabled
      ).toBe(false)
    );
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.next' }));

    // Payment: COD on by default; the gateways are set up later in Settings > Payments.
    await screen.findByText('onboarding.flow.payment.title');
    const cod = screen.getByRole('switch', { name: 'onboarding.flow.payment.cod' });
    expect(cod.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText('onboarding.flow.payment.moreLater')).toBeTruthy();
    answerFreeDelivery();
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.next' }));
    await waitFor(() =>
      expect(apiPut).toHaveBeenCalledWith('/api/v1/onboarding/stores/s1/payment-methods', {
        cod: true,
      })
    );

    // Plan (+ billing half): choosing a card saves at once with the existing trial-plan call, then Continue.
    await screen.findByText('onboarding.flow.plan.title');
    fireEvent.click(screen.getByRole('radio', { name: /Business/ }));
    await waitFor(() =>
      expect(apiPut).toHaveBeenCalledWith('/api/v1/stores/s1/billing/trial-plan', {
        planCode: 'business',
        interval: 'monthly',
      })
    );
    await waitFor(() => expect(primary().disabled).toBe(false));
    fireEvent.click(primary());

    // Live: summary then publish -> link, WhatsApp share, dashboard.
    await screen.findByText('onboarding.flow.live.title');
    // F6: the summary row names the chosen look from the registry. The useT mock renders a missing key as its path, so a
    // raw `onboarding.flow.template` (the 2026-11-02 production bug) would show up here as text starting with the namespace.
    const templateValue = screen.getByText(
      'onboarding.flow.live.checklistTemplate'
    ).nextElementSibling!;
    expect(templateValue.textContent).not.toMatch(/onboarding\./);
    expect(templateValue.textContent).toBeTruthy();
    // The #389 fix read the look from `store.template` (a skin id, never a look id) and showed a dash for every store.
    expect(templateValue.textContent).not.toBe('—');
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.live.publish' }));
    expect(await screen.findByText('onboarding.flow.live.doneTitle')).toBeTruthy();
    expect(apiPost).toHaveBeenCalledWith('/api/v1/onboarding/stores/s1/go-live');
    const wa = screen.getByRole('link', { name: /onboarding\.flow\.live\.whatsapp/ });
    expect(wa.getAttribute('href')).toContain('https://wa.me/?text=');
    expect(wa.getAttribute('href')).toContain(encodeURIComponent('https://my-shop.ebda.app'));
  });

  it('asks for a look again when the store was created but its look did not apply', async () => {
    mockState(verifiedNoStore);
    apiPost.mockResolvedValueOnce({
      data: { store: inactiveStore, lookApplied: false },
      error: null,
    });
    render(<OnboardingFlow />);
    fireEvent.change(await toStoreStep(), { target: { value: 'My Shop' } });
    fireEvent.click(await waitCreatable());
    await screen.findByText('onboarding.flow.template.title');
    expect(screen.getByText('onboarding.flow.template.lookNotApplied')).toBeTruthy();
    // Picking a look again goes through the normal PUT /look.
    fireEvent.click(screen.getByRole('radio', { name: new RegExp(BUILT.name.en) }));
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.next' }));
    await waitFor(() =>
      expect(apiPut).toHaveBeenCalledWith('/api/v1/stores/s1/look', {
        lookId: BUILT.id,
        design: 'reset',
      })
    );
  });

  it('shows no retry prompt when the look applied (or none was asked for)', async () => {
    mockState({ ...verifiedNoStore, store: inactiveStore, codEnabled: true });
    render(<OnboardingFlow />);
    await screen.findByText('onboarding.flow.template.title');
    expect(screen.queryByText('onboarding.flow.template.lookNotApplied')).toBeNull();
  });

  it('while saving the look the button is aria-busy with a saving label, and a thrown save does not stick', async () => {
    mockState({ ...verifiedNoStore, store: inactiveStore, codEnabled: true });
    let rejectPut: (e: Error) => void = () => {};
    apiPut.mockImplementationOnce(() => new Promise((_, rej) => (rejectPut = rej)));
    render(<OnboardingFlow />);
    await screen.findByText('onboarding.flow.template.title');
    fireEvent.click(screen.getByRole('radio', { name: new RegExp(BUILT.name.en) }));
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.next' }));
    const busy = await screen.findByRole('button', { name: 'onboarding.flow.template.saving' });
    expect(busy.getAttribute('aria-busy')).toBe('true');
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    rejectPut(new Error('network'));
    const next = await screen.findByRole('button', { name: 'onboarding.flow.next' });
    expect((next as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByRole('alert').textContent).toBe('onboarding.flow.template.saveFailed');
  });

  it('continuing without picking a look saves nothing (the store keeps its default)', async () => {
    mockState({ ...verifiedNoStore, store: inactiveStore, codEnabled: true });
    render(<OnboardingFlow />);
    await screen.findByText('onboarding.flow.template.title');
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.next' }));
    await screen.findByText('onboarding.flow.product.title');
    expect(apiPut).not.toHaveBeenCalled();
  });

  it('every step opens at the top with focus on its heading, also after Back', async () => {
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    try {
      mockState({ ...verifiedNoStore, store: inactiveStore, codEnabled: true });
      render(<OnboardingFlow />);
      const heading = async (key: string) => {
        const h = (await screen.findByText(`onboarding.flow.${key}.title`)) as HTMLElement;
        await waitFor(() => expect(document.activeElement).toBe(h));
        expect(h.tagName).toBe('H2');
        expect(h.getAttribute('tabindex')).toBe('-1');
        return h;
      };
      await heading('template');
      expect(scrollTo).toHaveBeenCalled();
      scrollTo.mockClear();
      // the page had been scrolled down by the long look list: the next step must not keep that position
      fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.next' }));
      await heading('product');
      expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 0 }));
      scrollTo.mockClear();
      fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.back' }));
      await heading('template');
      expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 0 }));
    } finally {
      scrollTo.mockRestore();
    }
  });

  it('blocks Continue when COD is switched off (a store needs one payment method)', async () => {
    mockState({ ...verifiedNoStore, store: inactiveStore, codEnabled: true });
    render(<OnboardingFlow />);
    await screen.findByText('onboarding.flow.template.title');
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.next' }));
    fireEvent.click(await screen.findByRole('button', { name: 'onboarding.flow.product.later' }));
    await screen.findByText('onboarding.flow.payment.title');
    fireEvent.click(screen.getByRole('switch', { name: 'onboarding.flow.payment.cod' }));
    expect(
      (screen.getByRole('button', { name: 'onboarding.flow.next' }) as HTMLButtonElement).disabled
    ).toBe(true);
    expect(screen.getAllByText('onboarding.flow.payment.needOne').length).toBeGreaterThan(0);
  });

  it('enables InstaPay with its handle during onboarding (FIX-006)', async () => {
    mockState({ ...verifiedNoStore, store: inactiveStore, codEnabled: true });
    render(<OnboardingFlow />);
    await screen.findByText('onboarding.flow.template.title');
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.next' }));
    fireEvent.click(await screen.findByRole('button', { name: 'onboarding.flow.product.later' }));
    await screen.findByText('onboarding.flow.payment.title');
    const next = () =>
      screen.getByRole('button', { name: 'onboarding.flow.next' }) as HTMLButtonElement;
    fireEvent.click(screen.getByRole('switch', { name: 'onboarding.flow.payment.instapay' }));
    // On with no handle/phone: blocked, with the reason shown.
    expect(next().disabled).toBe(true);
    expect(screen.getByText('onboarding.flow.payment.needHandleOrPhone')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('onboarding.flow.payment.handleLabel'), {
      target: { value: ' amelia@instapay ' },
    });
    expect(next().disabled).toBe(false);
    answerFreeDelivery();
    fireEvent.click(next());
    await waitFor(() =>
      expect(apiPut).toHaveBeenCalledWith('/api/v1/onboarding/stores/s1/payment-methods', {
        cod: true,
        instapay: { enabled: true, handle: 'amelia@instapay' },
      })
    );
  });

  it('allows InstaPay alone (COD off) once InstaPay has a handle', async () => {
    mockState({ ...verifiedNoStore, store: inactiveStore, codEnabled: true });
    render(<OnboardingFlow />);
    await screen.findByText('onboarding.flow.template.title');
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.next' }));
    fireEvent.click(await screen.findByRole('button', { name: 'onboarding.flow.product.later' }));
    await screen.findByText('onboarding.flow.payment.title');
    fireEvent.click(screen.getByRole('switch', { name: 'onboarding.flow.payment.cod' }));
    fireEvent.click(screen.getByRole('switch', { name: 'onboarding.flow.payment.instapay' }));
    fireEvent.change(screen.getByLabelText('onboarding.flow.payment.phoneLabel'), {
      target: { value: '01012345678' },
    });
    answerFreeDelivery();
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.next' }));
    await waitFor(() =>
      expect(apiPut).toHaveBeenCalledWith('/api/v1/onboarding/stores/s1/payment-methods', {
        cod: false,
        instapay: { enabled: true, phone: '01012345678' },
      })
    );
  });

  it('shows the localized go-live refusal and links back to the plan + billing step', async () => {
    mockState({ ...verifiedNoStore, store: inactiveStore, codEnabled: true });
    apiPost.mockImplementation(async (url: string) =>
      url.endsWith('/go-live')
        ? {
            data: null,
            error: {
              code: 'PAYMENT_METHOD_REQUIRED',
              message: 'Add a payment method first',
              status: 402,
            },
          }
        : { data: {}, error: null }
    );
    render(<OnboardingFlow />);
    await screen.findByText('onboarding.flow.template.title');
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.next' }));
    fireEvent.click(await screen.findByRole('button', { name: 'onboarding.flow.product.later' }));
    await screen.findByText('onboarding.flow.payment.title');
    answerFreeDelivery();
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.next' }));
    await screen.findByText('onboarding.flow.plan.title');
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.next' }));
    await screen.findByText('onboarding.flow.live.title');
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.live.publish' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Add a payment method first');
    expect(alert.textContent).not.toContain('publishFailed');
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.live.addPayment' }));
    expect(await screen.findByText('onboarding.flow.billing.title')).toBeTruthy();
    expect(screen.getByText('onboarding.flow.plan.title')).toBeTruthy();
  });

  it('rejects a non-positive price before calling the API', async () => {
    mockState({ ...verifiedNoStore, store: inactiveStore });
    render(<OnboardingFlow />);
    await screen.findByText('onboarding.flow.template.title');
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.next' }));
    await screen.findByText('onboarding.flow.product.title');
    fireEvent.change(screen.getByLabelText('onboarding.flow.product.name'), {
      target: { value: 'Free thing' },
    });
    fireEvent.change(screen.getByLabelText('onboarding.flow.product.price'), {
      target: { value: '0' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.product.add' }));
    expect(await screen.findByText('onboarding.flow.product.priceInvalid')).toBeTruthy();
    expect(apiPost).not.toHaveBeenCalled();
  });
});

describe('onboarding error and navigation regressions', () => {
  it('returns to the created store without offering a second creation', async () => {
    mockState({ ...verifiedNoStore, store: inactiveStore });
    render(<OnboardingFlow />);
    await screen.findByText('onboarding.flow.template.title');
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.back' }));
    expect(await screen.findByText('My shop')).toBeTruthy();
    expect(screen.queryByLabelText('onboarding.flow.store.name')).toBeNull();
    // Step 1 has no Back.
    expect(screen.queryByRole('button', { name: 'onboarding.flow.back' })).toBeNull();
    expect(apiPost).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.next' }));
    expect(await screen.findByText('onboarding.flow.template.title')).toBeTruthy();
  });
  it('does not claim a failed verification resend succeeded', async () => {
    mockState({ ...verifiedNoStore, user: { ...verifiedNoStore.user, emailVerified: false } });
    apiPost.mockResolvedValue({ data: null, error: { status: 429, code: 'RATE_LIMITED' } });
    render(<OnboardingFlow />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'onboarding.flow.verifyGate.resend' })
    );
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'onboarding.flow.verifyGate.rateLimited'
    );
    expect(screen.queryByText('onboarding.flow.verifyGate.resent')).toBeNull();
  });
});
