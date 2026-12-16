'use client';

import { useEffect, useRef, useState } from 'react';
import { Input } from '@ebda/ui';
import { Button } from '@/components/ui/Button';
import { FIELD_CLASSES } from '@/components/ui/tokens';
import { canonicalStoreSuffix, phoneOrBlankSchema, validateStoreSlug } from '@ebda/shared';
import { storeCreatedEventId } from '@ebda/shared';
import { apiGet, apiPost } from '../../../lib/api';
import { getEbdaTracker } from '../../../lib/ebda-tracker';
import { suggestStoreLinks } from './store-link';
import { StepFrame } from './StepFrame';
import { Check } from 'lucide-react';
import { useT } from '@/i18n/useT';
import { useInlineFormGuard } from '@/hooks/useInlineFormGuard';
import type { PlanSelection } from '../../../components/billing/types';
import {
  clearStoredSignupSlug,
  readStoredSignupSlug,
} from '../../../components/onboarding/signup-slug';
import { RequestForm } from '@/components/support/RequestForm';
import type { OnboardingStore, SlugCheck } from './types';

// Every state that comes from a check names the address it is about, so "the answer is for what is typed now" is a plain compare.
type SlugUi =
  | { kind: 'idle'; slug?: string }
  | { kind: 'checking'; slug: string }
  | { kind: 'available'; host: string; slug: string }
  | {
      kind: 'problem';
      key: 'taken' | 'reserved' | 'protected' | 'tooShort' | 'tooLong' | 'invalid';
      slug: string;
    };

const REASON_KEY = {
  SLUG_TAKEN: 'taken',
  SLUG_RESERVED: 'reserved',
  SLUG_PROTECTED: 'protected',
  SLUG_TOO_SHORT: 'tooShort',
  SLUG_TOO_LONG: 'tooLong',
  SLUG_INVALID_CHARS: 'invalid',
  SLUG_INVALID_HYPHEN: 'invalid',
} as const;

const DEBOUNCE_MS = 300;

export function StoreStep({
  plan,
  signupPhone = '',
  onCreated,
}: {
  /** A plan carried from the marketing site / signup page, sent so the trial is billed for it on day 15. */
  plan?: PlanSelection;
  /** The private sign-up mobile: the shop contact number starts as this and the merchant may change or clear it. */
  signupPhone?: string;
  onCreated: (store: OnboardingStore, lookApplied: boolean) => void;
}) {
  const t = useT('onboarding.flow.store');
  const [name, setName] = useState('');
  // SHOP-PHONE-AT-SETUP-1216: asked once, here. Shown to shoppers as the shop's contact number; blank = none.
  const [phone, setPhone] = useState(signupPhone);
  const [phoneError, setPhoneError] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  // The shop name is what the merchant types and the link follows it, so the name says whether anything would be lost.
  useInlineFormGuard(true, { name });
  const [slugUi, setSlugUi] = useState<SlugUi>({ kind: 'idle' });
  // A16: ask Ebda Store staff to release a protected address, or to raise the store limit.
  const [ask, setAsk] = useState<'slug' | 'cap' | null>(null);
  // A name carried from a store host's 404 ("Start your store as <slug>"): prefill, still checked live below.
  useEffect(() => {
    const carried = readStoredSignupSlug();
    if (carried) {
      setSlug(carried);
      setSlugTouched(true);
    }
  }, []);
  const [nameError, setNameError] = useState('');
  const [formError, setFormError] = useState('');
  const [creating, setCreating] = useState(false);
  // Only the newest availability answer may update the UI.
  const latest = useRef(0);
  // A click on Next while the address is still being checked is KEPT: the button shows busy, and the store is made the moment
  // the check says free (or the click is dropped when it says taken). `makingRef` makes sure one click makes one store.
  const [waiting, setWaiting] = useState(false);
  const makingRef = useRef(false);

  useEffect(() => {
    if (!slug) {
      setSlugUi({ kind: 'idle' });
      return;
    }
    // Format and reserved list are checked locally (same rules as the API) so
    // an obviously bad address never costs a request.
    const local = validateStoreSlug(slug);
    if (!local.ok) {
      setSlugUi({ kind: 'problem', key: REASON_KEY[local.code], slug });
      return;
    }
    const ticket = ++latest.current;
    setSlugUi({ kind: 'checking', slug });
    const timer = setTimeout(async () => {
      const { data, error } = await apiGet<SlugCheck>(
        `/api/v1/onboarding/slug-check?slug=${encodeURIComponent(slug)}`
      );
      if (ticket !== latest.current) return;
      if (error || !data) {
        setSlugUi({ kind: 'idle', slug });
      } else if (data.available) {
        setSlugUi({ kind: 'available', host: data.host, slug });
      } else {
        setSlugUi({ kind: 'problem', key: REASON_KEY[data.reason], slug });
      }
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [slug]);

  // While the merchant has not edited the link himself, it follows the name (debounced 300 ms).
  useEffect(() => {
    if (slugTouched) return;
    const timer = setTimeout(() => setSlug(suggestStoreLinks(name)[0] ?? ''), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [name, slugTouched]);

  function handleName(value: string) {
    setName(value);
    setNameError('');
  }

  // Alternatives for a taken link: the same integration point as the first suggestion.
  const alternatives =
    slugUi.kind === 'problem' && slugUi.key === 'taken'
      ? suggestStoreLinks(name)
          .filter(s => s !== slug)
          .slice(0, 2)
      : [];

  function handleSlug(value: string) {
    setSlugTouched(true);
    setSlug(value.toLowerCase().replace(/\s+/g, '-'));
  }

  // The address is not settled while the answer on screen is not about what is typed now (the check runs, or has not started),
  // or while the link still has to follow the name (the 300 ms debounce).
  const settling =
    slugUi.kind === 'checking' ||
    (slug !== '' && slugUi.slug !== slug) ||
    (!slugTouched && slug !== (suggestStoreLinks(name)[0] ?? ''));

  function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (creating || waiting || makingRef.current) return;
    setFormError('');
    if (!name.trim()) {
      setNameError(t('nameRequired'));
      return;
    }
    // the same check the API makes: blank is fine, anything else must be a real number
    if (phone.trim() && !phoneOrBlankSchema.safeParse(phone.trim()).success) {
      setPhoneError(t('contactPhoneInvalid'));
      return;
    }
    if (settling) {
      setWaiting(true);
      return;
    }
    if (slugUi.kind !== 'available') return;
    void createStore();
  }

  // The kept click goes on once the address is settled: free -> make the store, anything else -> stop waiting.
  useEffect(() => {
    if (!waiting || settling) return;
    setWaiting(false);
    if (slugUi.kind === 'available' && name.trim()) void createStore();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, settling, slugUi.kind]);

  async function createStore() {
    if (makingRef.current) return;
    makingRef.current = true;
    setCreating(true);
    const { data, error } = await apiPost<{ store: OnboardingStore; lookApplied?: boolean }>(
      '/api/v1/onboarding/store',
      {
        name: name.trim(),
        slug,
        language: document.documentElement.dir === 'rtl' ? 'ar' : 'en',
        ...(phone.trim() ? { contactPhone: phone.trim() } : {}),
        ...(plan ? { plan: { planCode: plan.planCode, interval: plan.interval } } : {}),
      }
    );
    setCreating(false);
    makingRef.current = false;
    if (error || !data) {
      if (error?.code === 'SLUG_TAKEN') setSlugUi({ kind: 'problem', key: 'taken', slug });
      else if (error?.code === 'SLUG_RESERVED')
        setSlugUi({ kind: 'problem', key: 'reserved', slug });
      else if (error?.code === 'SLUG_PROTECTED')
        setSlugUi({ kind: 'problem', key: 'protected', slug });
      else if (error?.code === 'STORE_DAILY_LIMIT') setFormError(t('dailyLimit'));
      else if (error?.code === 'STORE_LIMIT_REACHED') {
        // the per-account limit (3): staff can grant a higher one, so show the request form
        setFormError(t('limit'));
        setAsk('cap');
      } else setFormError(t('createFailed'));
      return;
    }
    // StoreCreated: same event_id as the server's Conversions API event (dedup).
    getEbdaTracker()?.track('store_created', { eventId: storeCreatedEventId(data.store.id) });
    clearStoredSignupSlug();
    onCreated(data.store, data.lookApplied !== false);
  }

  const problemKey = slugUi.kind === 'problem' ? slugUi.key : null;
  return (
    <StepFrame
      step="store"
      primary={{
        formId: 'store-form',
        // never dead while the check runs: the click is kept and the button shows busy
        disabled: creating || slugUi.kind === 'problem' || (slugUi.kind === 'idle' && !settling),
        loading: creating || waiting,
      }}
    >
      <form id="store-form" onSubmit={handleCreate} className="space-y-5" noValidate>
        {/* Always mounted, so a screen reader announces the text when it appears. Making the store takes several seconds. */}
        <p
          role="status"
          data-testid="store-creating"
          className={creating ? 'text-sm text-muted-foreground' : 'sr-only'}
        >
          {creating ? t('creating') : ''}
        </p>
        {formError && (
          <div
            role="alert"
            className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive-ink"
          >
            {formError}
          </div>
        )}
        <Input
          id="store-name"
          label={t('name')}
          value={name}
          onChange={e => handleName(e.target.value)}
          placeholder={t('namePlaceholder')}
          error={nameError || undefined}
          autoComplete="organization"
        />
        <div>
          <label htmlFor="store-slug" className="block text-sm font-medium text-foreground">
            {t('slug')}
          </label>
          <p id="store-slug-help" className="mb-2 text-sm text-muted-foreground">
            {t('slugHelp')}
          </p>
          <div
            dir="ltr"
            data-testid="store-link-group"
            className="flex items-center rounded-md bg-background px-3 ring-1 ring-inset ring-input focus-within:ring-2 focus-within:ring-primary"
          >
            <input
              id="store-slug"
              dir="ltr"
              value={slug}
              onChange={e => handleSlug(e.target.value)}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              aria-describedby="store-slug-help store-slug-status"
              aria-invalid={problemKey ? true : undefined}
              className="h-11 min-w-0 flex-1 bg-transparent text-base placeholder:text-muted-foreground focus:outline-none focus-visible:ring-0 focus-visible:ring-offset-0 sm:text-sm"
            />
            <bdi dir="ltr" className="shrink-0 text-base text-muted-foreground sm:text-sm">
              {canonicalStoreSuffix()}
            </bdi>
          </div>
          <div
            id="store-slug-status"
            role="status"
            aria-live="polite"
            className="mt-2 min-h-6 text-sm"
          >
            {slugUi.kind === 'checking' && (
              <span className="text-muted-foreground">{t('checking')}</span>
            )}
            {slugUi.kind === 'available' && (
              <span className="inline-flex items-center gap-1 text-success-ink">
                <Check className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                {t('available')}
              </span>
            )}
            {problemKey === 'taken' && (
              <span className="text-destructive-ink">
                {alternatives.length > 0 ? t('takenTry') : t('taken')}
              </span>
            )}
            {problemKey && problemKey !== 'taken' && (
              <span className="text-destructive-ink">{t(problemKey)}</span>
            )}
            {alternatives.length > 0 && (
              <span className="mt-2 flex flex-wrap gap-2">
                {alternatives.map(alt => (
                  <Button
                    key={alt}
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setSlugTouched(true);
                      setSlug(alt);
                    }}
                  >
                    <bdi dir="ltr">{alt}</bdi>
                  </Button>
                ))}
              </span>
            )}
          </div>
          {problemKey === 'protected' && ask !== 'slug' && (
            <Button type="button" variant="outline" className="mt-2" onClick={() => setAsk('slug')}>
              {t('claimAddress')}
            </Button>
          )}
        </div>
        <div>
          <label
            htmlFor="store-contact-phone"
            className="block text-sm font-medium text-foreground"
          >
            {t('contactPhone')}
          </label>
          <p id="store-contact-phone-help" className="mb-2 text-sm text-muted-foreground">
            {t('contactPhoneHelp')}
          </p>
          <input
            id="store-contact-phone"
            type="tel"
            dir="ltr"
            inputMode="tel"
            autoComplete="tel-national"
            value={phone}
            onChange={e => {
              setPhone(e.target.value);
              setPhoneError('');
            }}
            aria-describedby="store-contact-phone-help store-contact-phone-error"
            aria-invalid={phoneError ? true : undefined}
            className={FIELD_CLASSES}
          />
          <p
            id="store-contact-phone-error"
            role="alert"
            className="mt-1 min-h-5 text-sm text-destructive-ink"
          >
            {phoneError}
          </p>
        </div>
        {ask && (
          <div className="rounded-lg border border-border p-4">
            <RequestForm
              mode={ask}
              slug={slug}
              onDone={() => undefined}
              onCancel={() => setAsk(null)}
            />
          </div>
        )}
      </form>
    </StepFrame>
  );
}
