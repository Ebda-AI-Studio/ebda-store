'use client';

/**
 * Content tab for the HEADER and FOOTER sections of the visual editor: the
 * menu links, the utility bar and the footer link columns.
 *
 * Same data shapes as the classic builder (`stores.settings.navMenu`,
 * `footerLinks`, `utilityBar` — see NavMenuEditor / FooterLinksEditor), but the
 * edits go into the DRAFT document (`PageDefinition.chrome`) and become live
 * only on Publish. The current live values are the starting point; until a list
 * is edited here nothing is stored for it.
 *
 * Every link is checked with `isSafeUrl` before it reaches the draft: a value
 * that is not a relative path or http(s)/mailto/tel stays in the field with an
 * inline error and is never dispatched (the API schema rejects it too).
 */
import { fieldControlClasses } from '../../../../../components/ui/Field';
import { Button } from '@/components/ui/Button';
import { useEffect, useState } from 'react';
import { useLocale } from 'next-intl';
import {
  FOOTER_COLUMNS,
  FOOTER_CONTACT_FLAGS,
  footerIconFlag,
  footerSocialKeysOf,
  resolveFooterContacts,
  MAX_FOOTER_LINKS_PER_COLUMN,
  MAX_NAV_ITEMS,
  MAX_UTILITY_LINKS,
  isSafeUrl,
  unsavedFooterColumns,
  type DraftChrome,
  type FooterColumnLink,
} from '@ebda/shared';
import { useT } from '@/i18n/useT';
import { MediaPicker } from './MediaPicker';
import { Toggle } from '../../../../../components/Toggle';
import { apiGet } from '../../../../../lib/api';
import { DEFAULT_MENU } from '../../../../../components/NavMenuEditor';
import { DEFAULT_UTILITY_LINKS } from '../../../../../components/FooterLinksEditor';

/** One editable row; footer/utility `name` and `label` are both `label` here. */
interface Row {
  label: string;
  labelAr: string;
  href: string;
  enabled?: boolean;
}

type Settings = Record<string, unknown>;
const obj = (v: unknown): Settings =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Settings) : {};
const str = (v: unknown) => (typeof v === 'string' ? v : '');

function rowsFrom(value: unknown, labelKey: 'label' | 'name', fallback: Row[]): Row[] {
  if (!Array.isArray(value)) return fallback;
  const rows = value
    .filter(v => v && typeof v === 'object' && typeof obj(v).href === 'string')
    .map(v => {
      const o = obj(v);
      return {
        label: str(o[labelKey]),
        labelAr: str(o[`${labelKey}Ar`]),
        href: str(o.href),
        enabled: typeof o.enabled === 'boolean' ? o.enabled : undefined,
      };
    });
  return rows.length > 0 ? rows : fallback;
}

const fromDefaults = (
  items: Array<{ label?: string; name?: string; labelAr?: string; nameAr?: string; href: string }>
): Row[] =>
  items.map(i => ({
    label: i.label ?? i.name ?? '',
    labelAr: i.labelAr ?? i.nameAr ?? '',
    href: i.href,
    enabled: true,
  }));

/** The links of a footer column the storefront renders for a store that saved none, as editor rows. */
const rowsOfUnsaved = (links: FooterColumnLink[]): Row[] =>
  links.map(l => ({ label: l.name, labelAr: l.nameAr ?? '', href: l.href, enabled: true }));

/** What the public store payload (the SAME one the storefront renders from) carries for the footer seed. */
interface PublicStorePayload {
  store?: { template?: string | null; settings?: Settings; locationsEnabled?: boolean | null };
  enabledFeatures?: string[] | null;
  disabledCmsSlugs?: string[] | null;
}

/** Rows -> the stored shape (`name` for footer columns, `label` otherwise). */
function toStored(rows: Row[], labelKey: 'label' | 'name', withEnabled = true) {
  return rows.map(r => ({
    [labelKey]: r.label,
    ...(r.labelAr ? { [`${labelKey}Ar`]: r.labelAr } : {}),
    href: r.href,
    ...(withEnabled && r.enabled !== undefined ? { enabled: r.enabled } : {}),
  }));
}

function LinkList({
  title,
  testId,
  initial,
  max,
  onCommit,
}: {
  title: string;
  testId: string;
  initial: Row[];
  max: number;
  onCommit: (rows: Row[]) => void;
}) {
  const t = useT('builder.settings');
  const [rows, setRows] = useState(initial);

  const update = (next: Row[]) => {
    setRows(next);
    // A half-typed or unsafe link stays local: nothing unsafe reaches the draft.
    if (next.every(r => r.href === '' || isSafeUrl(r.href))) onCommit(next);
  };
  const edit = (i: number, patch: Partial<Row>) =>
    update(rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= rows.length) return;
    const next = [...rows];
    [next[i], next[j]] = [next[j], next[i]];
    update(next);
  };

  const input = fieldControlClasses();
  return (
    <fieldset className="space-y-2" data-testid={testId}>
      <legend className="text-sm font-semibold text-foreground">{title}</legend>
      {rows.map((r, i) => {
        const bad = r.href !== '' && !isSafeUrl(r.href);
        return (
          <div key={i} className="space-y-1.5 rounded-lg border border-border p-2">
            <div className="grid grid-cols-1 gap-1.5 xl:grid-cols-2">
              <label className="block">
                <span className="mb-0.5 block text-xs text-muted-foreground">
                  {t('chromeLabelAr')}
                </span>
                <input
                  dir="rtl"
                  value={r.labelAr}
                  maxLength={80}
                  onChange={e => edit(i, { labelAr: e.target.value })}
                  className={input}
                  data-testid={`${testId}-labelAr-${i}`}
                />
              </label>
              <label className="block">
                <span className="mb-0.5 block text-xs text-muted-foreground">
                  {t('chromeLabelEn')}
                </span>
                <input
                  dir="ltr"
                  value={r.label}
                  maxLength={80}
                  onChange={e => edit(i, { label: e.target.value })}
                  className={input}
                  data-testid={`${testId}-label-${i}`}
                />
              </label>
            </div>
            <label className="block">
              <span className="mb-0.5 block text-xs text-muted-foreground">{t('chromeLink')}</span>
              <input
                dir="ltr"
                value={r.href}
                maxLength={500}
                aria-invalid={bad}
                placeholder="/products"
                onChange={e => edit(i, { href: e.target.value })}
                className={`${input} ${bad ? 'border-destructive' : ''}`}
                data-testid={`${testId}-href-${i}`}
              />
            </label>
            {bad && (
              <p role="alert" className="text-xs text-destructive-ink">
                {t('chromeUnsafeLink')}
              </p>
            )}
            <div className="flex items-center gap-1 text-xs">
              <Button
                variant="outline"
                size="sm"
                type="button"
                onClick={() => move(i, -1)}
                disabled={i === 0}
              >
                {t('chromeUp')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                type="button"
                onClick={() => move(i, 1)}
                disabled={i === rows.length - 1}
              >
                {t('chromeDown')}
              </Button>
              <span className="flex-1" />
              <Button
                variant="ghost"
                size="sm"
                type="button"
                onClick={() => update(rows.filter((_, idx) => idx !== i))}
                className="text-destructive-ink"
                data-testid={`${testId}-remove-${i}`}
              >
                {t('chromeRemove')}
              </Button>
            </div>
          </div>
        );
      })}
      <Button
        variant="outline"
        size="sm"
        type="button"
        disabled={rows.length >= max}
        onClick={() => update([...rows, { label: '', labelAr: '', href: '/', enabled: true }])}
        data-testid={`${testId}-add`}
      >
        {t('chromeAdd')}
      </Button>
    </fieldset>
  );
}

/** One logo (en or ar): the current value and a picker on the media library. Removal stays in Branding. */
function LogoPicker({
  storeId,
  title,
  testId,
  value,
  onPick,
}: {
  storeId: string;
  title: string;
  testId: string;
  value: string;
  onPick: (url: string) => void;
}) {
  const t = useT('builder.settings');
  const [open, setOpen] = useState(false);
  return (
    <div className="flex items-center gap-2" data-testid={testId}>
      {value ? (
        <img
          src={value}
          alt=""
          className="h-12 w-12 rounded-md border border-border object-contain"
        />
      ) : (
        <span
          className="h-12 w-12 rounded-md border border-dashed border-border"
          aria-hidden="true"
        />
      )}
      <div className="flex flex-col items-start">
        <span className="text-xs text-muted-foreground">{title}</span>
        <Button
          variant="link"
          size="sm"
          type="button"
          onClick={() => setOpen(true)}
          aria-label={`${value ? t('changeImage') : t('chooseImage')}: ${title}`}
        >
          {value ? t('changeImage') : t('chooseImage')}
        </Button>
      </div>
      {open && (
        <MediaPicker
          storeId={storeId}
          onClose={() => setOpen(false)}
          onPick={url => {
            onPick(url);
            setOpen(false);
          }}
        />
      )}
    </div>
  );
}

interface Props {
  storeId: string;
  kind: 'header' | 'footer';
  /** The draft's pending patch (`doc.chrome`). */
  chrome: DraftChrome | undefined;
  /** Changes when a publish/restore moved the live values, so they are re-read. */
  liveVersion: number | null;
  onChange: (patch: DraftChrome) => void;
  /** The effective theme (live + draft) and a writer for ONE footer contact switch (a draft edit). */
  theme?: Record<string, unknown>;
  onTheme?: (patch: Record<string, boolean>) => void;
}

/** What the live store has to show in the footer: the lines and the icons the switches act on. */
interface StoreContacts {
  email: string;
  phone: string;
  whatsapp: string;
  socialLinks: Record<string, string | undefined>;
}

/**
 * Footer contacts: one switch per line and per social icon the shop has. A switch shows what the footer
 * shows now (the shared rule decides until the merchant chooses), and a click stores the choice.
 */
function FooterContactSwitches({
  contacts,
  theme,
  onTheme,
}: {
  contacts: StoreContacts;
  theme: Record<string, unknown>;
  onTheme: (patch: Record<string, boolean>) => void;
}) {
  const t = useT('builder.settings');
  const socialKeys = footerSocialKeysOf(contacts.socialLinks, contacts.whatsapp);
  const shown = resolveFooterContacts({ ...contacts, socialKeys, theme });
  const rows: Array<{ flag: string; label: string; on: boolean }> = [];
  if (contacts.email.trim())
    rows.push({ flag: FOOTER_CONTACT_FLAGS[0], label: t('chromeContactEmail'), on: shown.email });
  if (contacts.phone.trim())
    rows.push({ flag: FOOTER_CONTACT_FLAGS[1], label: t('chromeContactPhone'), on: shown.phone });
  // The labelled line shows only for a number WhatsApp can open.
  if (contacts.whatsapp.trim())
    rows.push({
      flag: FOOTER_CONTACT_FLAGS[2],
      label: t('chromeContactWhatsapp'),
      on: shown.whatsappLine,
    });
  for (const k of socialKeys)
    rows.push({
      flag: footerIconFlag(k),
      label: t('chromeContactIcon', { name: t(`chromeSocial_${k}`) }),
      on: shown.icons.includes(k),
    });
  if (rows.length === 0) return null;
  return (
    <fieldset
      className="space-y-2"
      data-testid="footer-contacts"
      data-setting-id="builder.footer-contacts"
    >
      <legend className="text-sm font-semibold text-foreground">{t('chromeContactsTitle')}</legend>
      <p className="text-sm text-muted-foreground">{t('chromeContactsHint')}</p>
      {rows.map(r => (
        <label
          key={r.flag}
          className="flex min-h-11 items-center justify-between gap-2 text-sm"
          data-testid={`footer-contact-${r.flag}`}
        >
          <span>{r.label}</span>
          <Toggle checked={r.on} onChange={on => onTheme({ [r.flag]: on })} label={r.label} />
        </label>
      ))}
    </fieldset>
  );
}

export function ChromeContentPanel({
  storeId,
  kind,
  chrome,
  liveVersion,
  onChange,
  theme,
  onTheme,
}: Props) {
  const t = useT('builder.settings');
  const locale = useLocale();
  const [live, setLive] = useState<Settings | null>(null);
  /** The footer columns the storefront renders for a store that saved none (null = it saved some). From ONE shared function. */
  const [unsaved, setUnsaved] = useState<ReturnType<typeof unsavedFooterColumns>>(null);
  const [liveLogos, setLiveLogos] = useState({ logo: '', logoAr: '' });
  const [contacts, setContacts] = useState<StoreContacts>({
    email: '',
    phone: '',
    whatsapp: '',
    socialLinks: {},
  });
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLive(null);
    setFailed(false);
    void apiGet<{
      store: {
        settings?: Settings;
        logo?: string | null;
        logoAr?: string | null;
        email?: string | null;
        phone?: string | null;
        whatsapp?: string | null;
        socialLinks?: Record<string, string | undefined> | null;
        template?: string | null;
        locationsEnabled?: boolean | null;
      };
    }>(`/api/v1/stores/${storeId}`).then(async r => {
      if (cancelled) return;
      if (r.error || !r.data) return setFailed(true);
      // The footer seed reads the AUTHENTICATED store (settings, template, locationsEnabled): it works for every store, including
      // a new self-serve one that is still 'inactive' (the public read 404s for those). The public payload only adds the
      // Bundles flag and the hidden pages, as a best-effort extra for the footer: a failed public read never fails the panel
      // and the header never calls it.
      let pub: PublicStorePayload = {};
      if (kind === 'footer') {
        const res = await apiGet<PublicStorePayload>(`/api/v1/public/stores/${storeId}`);
        if (cancelled) return;
        if (!res.error && res.data) pub = res.data;
      }
      const s = obj(r.data.store?.settings);
      setLiveLogos({ logo: r.data.store?.logo ?? '', logoAr: r.data.store?.logoAr ?? '' });
      setContacts({
        email: r.data.store?.email ?? '',
        phone: r.data.store?.phone ?? '',
        whatsapp: r.data.store?.whatsapp ?? '',
        socialLinks: r.data.store?.socialLinks ?? {},
      });
      setUnsaved(
        unsavedFooterColumns({
          navMenu: s.navMenu,
          footerLinks: s.footerLinks,
          utilityBar: s.utilityBar,
          template: r.data.store?.template ?? pub.store?.template,
          locationsEnabled: r.data.store?.locationsEnabled ?? pub.store?.locationsEnabled,
          enabledFeatures: pub.enabledFeatures,
          disabledCmsSlugs: pub.disabledCmsSlugs,
        })
      );
      setLive(s);
    });
    return () => {
      cancelled = true;
    };
  }, [storeId, liveVersion, kind]);

  // Each edit sends ONLY the key it changed; the editor merges it into the
  // latest document, so two edits in one tick never drop each other.
  const current = chrome;
  const footer = (cols: Partial<NonNullable<DraftChrome['footerLinks']>>) =>
    onChange({ footerLinks: cols });
  const utility = (u: Partial<NonNullable<DraftChrome['utilityBar']>>) =>
    onChange({ utilityBar: u });

  if (failed)
    return (
      <p role="alert" className="text-xs text-destructive-ink">
        {t('chromeLoadFailed')}
      </p>
    );
  if (!live) return <p className="text-xs text-muted-foreground">{t('chromeLoading')}</p>;

  const liveFooter = obj(live.footerLinks);
  const liveUtility = obj(live.utilityBar);
  const dir = locale === 'ar' ? 'rtl' : 'ltr';

  return (
    <div className="space-y-4" dir={dir} data-testid={`${kind}-chrome-content`}>
      <p className="rounded-lg border border-dashed border-border p-2 text-xs text-muted-foreground">
        {t(kind === 'header' ? 'headerContentNote' : 'footerContentNote')}
        {kind === 'header' && (
          <>
            {' · '}
            <a href={`/stores/${storeId}/branding`} className="text-primary hover:underline">
              {t('editInBranding')}
            </a>
          </>
        )}
      </p>

      {kind === 'header' && (
        <>
          <div className="space-y-2" data-testid="chrome-logo">
            <p className="text-sm font-semibold text-foreground">{t('chromeLogoTitle')}</p>
            <LogoPicker
              key={`logo-${liveVersion}`}
              storeId={storeId}
              title={t('chromeLogoEn')}
              testId="chrome-logo-en"
              value={current?.logo || liveLogos.logo}
              onPick={url => onChange({ logo: url })}
            />
            <LogoPicker
              key={`logoAr-${liveVersion}`}
              storeId={storeId}
              title={t('chromeLogoAr')}
              testId="chrome-logo-ar"
              value={current?.logoAr || liveLogos.logoAr}
              onPick={url => onChange({ logoAr: url })}
            />
          </div>
          <LinkList
            key={`nav-${liveVersion}`}
            title={t('chromeMenuTitle')}
            testId="chrome-nav"
            max={MAX_NAV_ITEMS}
            initial={
              current?.navMenu
                ? rowsFrom(current.navMenu, 'label', [])
                : rowsFrom(live.navMenu, 'label', fromDefaults(DEFAULT_MENU))
            }
            onCommit={rows => onChange({ navMenu: toStored(rows, 'label', false) as never })}
          />
          <div className="space-y-2">
            <label className="flex items-center justify-between text-sm">
              <span>{t('chromeUtilityEnabled')}</span>
              <Toggle
                checked={current?.utilityBar?.enabled ?? liveUtility.enabled !== false}
                onChange={on => utility({ enabled: on })}
                label={t('chromeUtilityEnabled')}
              />
            </label>
            <LinkList
              key={`utility-${liveVersion}`}
              title={t('chromeUtilityTitle')}
              testId="chrome-utility"
              max={MAX_UTILITY_LINKS}
              initial={
                current?.utilityBar?.links
                  ? rowsFrom(current.utilityBar.links, 'label', [])
                  : rowsFrom(liveUtility.links, 'label', fromDefaults(DEFAULT_UTILITY_LINKS))
              }
              onCommit={rows => utility({ links: toStored(rows, 'label') as never })}
            />
          </div>
        </>
      )}

      {kind === 'footer' && (
        <>
          {unsaved !== null && !current?.footerLinks?.shop && unsaved.shop.length > 0 && (
            <p className="text-sm text-muted-foreground" data-testid="chrome-footer-from-menu">
              {t('chromeFooterFromMenu')}
            </p>
          )}
          {unsaved !== null && !current?.footerLinks?.shop && unsaved.overflow > 0 && (
            <p
              role="note"
              className="text-sm text-destructive-ink"
              data-testid="chrome-footer-overflow"
            >
              {t('chromeFooterOverflow', { n: unsaved.overflow, max: MAX_FOOTER_LINKS_PER_COLUMN })}
            </p>
          )}
          {FOOTER_COLUMNS.map(col => (
            <LinkList
              key={`${col}-${liveVersion}`}
              title={t(`chromeFooter_${col}`)}
              testId={`chrome-footer-${col}`}
              max={MAX_FOOTER_LINKS_PER_COLUMN}
              initial={
                current?.footerLinks?.[col]
                  ? rowsFrom(current.footerLinks[col], 'name', [])
                  : unsaved
                    ? rowsOfUnsaved(unsaved[col])
                    : rowsFrom(liveFooter[col], 'name', [])
              }
              onCommit={rows => {
                // A store that saved no footer columns shows its main menu: the first edit commits EVERY column as it is shown (the
                // shared `unsavedFooterColumns`, the same one the footers use), not only the edited one, so no link the shopper
                // sees is lost. A store with saved columns is never seeded: they stay as stored.
                const shown: Partial<NonNullable<DraftChrome['footerLinks']>> = {};
                if (unsaved)
                  for (const other of FOOTER_COLUMNS) {
                    if (other === col || current?.footerLinks?.[other]) continue;
                    if (unsaved[other].length > 0)
                      shown[other] = toStored(rowsOfUnsaved(unsaved[other]), 'name') as never;
                  }
                footer({ ...shown, [col]: toStored(rows, 'name') as never });
              }}
            />
          ))}
          <label className="flex items-center justify-between text-sm">
            <span>{t('chromeNewsletter')}</span>
            <Toggle
              checked={
                current?.footerLinks?.newsletterEnabled ?? liveFooter.newsletterEnabled !== false
              }
              onChange={on => footer({ newsletterEnabled: on })}
              label={t('chromeNewsletter')}
            />
          </label>
          {onTheme && (
            <FooterContactSwitches contacts={contacts} theme={theme ?? {}} onTheme={onTheme} />
          )}
        </>
      )}
    </div>
  );
}
