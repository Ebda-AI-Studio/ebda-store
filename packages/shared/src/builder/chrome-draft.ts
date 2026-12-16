/**
 * Draft header / footer content edits for the visual builder.
 *
 * The storefront's header menu, the footer link columns and the utility bar are
 * NOT part of `layout_settings`: the classic builder saves them straight into
 * `stores.settings` (`navMenu`, `footerLinks`, `utilityBar`) through
 * `PUT /stores/:id`, which is live at once. The visual editor must not do that,
 * so (same shape of fix as THEME-DRAFT-1) its edits travel in the page document
 * as `PageDefinition.chrome` — a PATCH of exactly those three keys, in the SAME
 * shapes the classic builder writes — and follow the draft / publish / rollback
 * lifecycle:
 *
 *   draft save -> stored in the draft revision only (nothing public changes)
 *   publish    -> merged over `stores.settings` in the SAME `stores` update as
 *                 the `layout_settings` back-write (one statement), then the
 *                 existing post-commit purge covers every cache layer
 *   rollback   -> re-applies the target revision's patch (a revision without
 *                 `chrome` leaves the live settings alone)
 *
 * Every link goes through `isSafeUrl` (relative paths or http/https/mailto/tel;
 * `javascript:`, `data:` and friends are rejected) at the schema, so an unsafe
 * href can never be saved to a draft, let alone published.
 *
 * A draft may hold half-typed rows (blank label or blank link) so autosave can
 * persist them; publish drops blank rows, exactly like the classic editor's save.
 */
import { z } from 'zod/v3';
import { isSafeUrl } from '../utils/safe-url';

/** A blank link is allowed in a draft (a row being typed); anything else must be safe. */
const hrefSchema = z
  .string()
  .max(500)
  .refine(v => v === '' || isSafeUrl(v), {
    message: 'Link must be a relative path or use http(s)/mailto/tel; javascript: is not allowed',
  });
const textSchema = z.string().max(80);

/**
 * A draft logo: an http(s) or site-relative image URL (blank = unchanged). mailto:/tel: pass
 * `isSafeUrl` but are not images, so they are refused here. The API additionally requires the
 * file to live on our media origin before a draft is saved (a logo is fetched server-side).
 */
const logoUrlSchema = z
  .string()
  .max(500)
  .refine(v => v === '' || (isSafeUrl(v) && !/^(mailto|tel):/i.test(v.trim())), {
    message: 'Logo must be an image URL (relative path or http/https); javascript: is not allowed',
  });

export const MAX_NAV_ITEMS = 12;
/** Links the storefront adds to the menu by itself (Locations, Bundles): the footer of a store with no saved columns shows them too. */
const AUTO_NAV_ENTRIES = 2;
/**
 * A footer column holds a full menu plus the entries the storefront adds (12 + Locations + Bundles): the editor seeds a store's
 * unsaved footer from exactly that, so the first edit must commit a document the schema accepts.
 */
export const MAX_FOOTER_LINKS_PER_COLUMN = MAX_NAV_ITEMS + AUTO_NAV_ENTRIES;
export const MAX_UTILITY_LINKS = 8;

const navItemSchema = z
  .object({ label: textSchema, labelAr: textSchema.optional(), href: hrefSchema })
  .strict();

const footerLinkSchema = z
  .object({
    name: textSchema,
    nameAr: textSchema.optional(),
    href: hrefSchema,
    enabled: z.boolean().optional(),
  })
  .strict();

const utilityLinkSchema = z
  .object({
    label: textSchema,
    labelAr: textSchema.optional(),
    href: hrefSchema,
    enabled: z.boolean().optional(),
  })
  .strict();

/**
 * The footer legal row's settings (`settings.footerLinks.bottomBar`, S-01): the
 * bar switch, the per-link toggles and the © override. Every route that writes
 * settings validates it (store.routes `addSettingsIssues`), and the builder's
 * chrome patch carries it. Unknown legacy keys from rows written before the
 * 2026-05-21 removal are tolerated (ignored by the storefront).
 */
export const COPYRIGHT_OVERRIDE_MAX = 200;
export const footerBottomBarSchema = z.object({
  enabled: z.boolean().optional(),
  copyrightOverride: z.string().max(COPYRIGHT_OVERRIDE_MAX).optional(),
  copyrightOverrideAr: z.string().max(COPYRIGHT_OVERRIDE_MAX).optional(),
  privacyEnabled: z.boolean().optional(),
  termsEnabled: z.boolean().optional(),
  shippingEnabled: z.boolean().optional(),
  returnsEnabled: z.boolean().optional(),
});
/**
 * Tolerant read of a STORED bottomBar before it is validated (FU46 M-7). A row saved before the
 * 2026-05-21 removal can hold `copyrightOverride: null` or an over-long string, and every
 * settings PUT re-validates the whole blob, so the strict schema answered 400 on a field the
 * merchant never touched. null reads as unset and a long value is clamped (the admin input is
 * capped at 200 and the storefront clamps on read too). Any other shape is returned untouched
 * for the schema to judge.
 */
export function normalizeStoredBottomBar(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const out: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  for (const key of ['copyrightOverride', 'copyrightOverrideAr']) {
    const v = out[key];
    if (v === null) delete out[key];
    else if (typeof v === 'string') out[key] = v.slice(0, COPYRIGHT_OVERRIDE_MAX);
  }
  return out;
}
export type FooterBottomBarSettings = z.infer<typeof footerBottomBarSchema>;

/**
 * The bottom bar as a DRAFT / SNAPSHOT carries it: the same keys, and `null` = "not set" (applying the patch removes the key).
 * `''` is a real value and stays `''`. The settings routes keep the strict non-null `footerBottomBarSchema`.
 */
const draftBottomBarSchema = z.object({
  enabled: z.boolean().nullable().optional(),
  copyrightOverride: z.string().max(COPYRIGHT_OVERRIDE_MAX).nullable().optional(),
  copyrightOverrideAr: z.string().max(COPYRIGHT_OVERRIDE_MAX).nullable().optional(),
  privacyEnabled: z.boolean().nullable().optional(),
  termsEnabled: z.boolean().nullable().optional(),
  shippingEnabled: z.boolean().nullable().optional(),
  returnsEnabled: z.boolean().nullable().optional(),
});
/** Every bottom-bar key a full snapshot records explicitly. */
export const BOTTOM_BAR_BOOLEAN_KEYS = [
  'enabled',
  'privacyEnabled',
  'termsEnabled',
  'shippingEnabled',
  'returnsEnabled',
] as const;
export const BOTTOM_BAR_TEXT_KEYS = ['copyrightOverride', 'copyrightOverrideAr'] as const;

export const draftChromeSchema = z
  .object({
    logo: logoUrlSchema.optional(),
    logoAr: logoUrlSchema.optional(),
    // `null` = "not set" at EVERY level below: applying the patch removes the key again (a restore of a version that had it unset).
    navMenu: z.array(navItemSchema).max(MAX_NAV_ITEMS).nullable().optional(),
    footerLinks: z
      .object({
        shop: z.array(footerLinkSchema).max(MAX_FOOTER_LINKS_PER_COLUMN).nullable().optional(),
        support: z.array(footerLinkSchema).max(MAX_FOOTER_LINKS_PER_COLUMN).nullable().optional(),
        company: z.array(footerLinkSchema).max(MAX_FOOTER_LINKS_PER_COLUMN).nullable().optional(),
        newsletterEnabled: z.boolean().nullable().optional(),
        bottomBar: draftBottomBarSchema.optional(),
      })
      .strict()
      .optional(),
    utilityBar: z
      .object({
        enabled: z.boolean().nullable().optional(),
        links: z.array(utilityLinkSchema).max(MAX_UTILITY_LINKS).nullable().optional(),
      })
      .strict()
      .nullable()
      .optional(),
  })
  .strict();

export type DraftChrome = z.infer<typeof draftChromeSchema>;
export type DraftNavItem = z.infer<typeof navItemSchema>;
export type DraftFooterLink = z.infer<typeof footerLinkSchema>;
export type DraftUtilityLink = z.infer<typeof utilityLinkSchema>;

export const FOOTER_COLUMNS = ['shop', 'support', 'company'] as const;
export type FooterColumn = (typeof FOOTER_COLUMNS)[number];

const asObject = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

const clean = (s: string | undefined) => (s ?? '').trim();
const optional = (s: string | undefined) => clean(s) || undefined;

/** Blank rows and unsafe hrefs dropped; text trimmed (what the classic save does). */
function cleanNav(items: DraftNavItem[]) {
  return items
    .map(i => ({ label: clean(i.label), labelAr: optional(i.labelAr), href: clean(i.href) }))
    .filter(i => i.label && i.href && isSafeUrl(i.href));
}

function cleanFooter(items: DraftFooterLink[]) {
  return items
    .map(i => ({
      name: clean(i.name),
      nameAr: optional(i.nameAr),
      href: clean(i.href),
      enabled: i.enabled ?? true,
    }))
    .filter(i => i.name && i.href && isSafeUrl(i.href));
}

function cleanUtility(items: DraftUtilityLink[]) {
  return items
    .map(i => ({
      label: clean(i.label),
      labelAr: optional(i.labelAr),
      href: clean(i.href),
      enabled: i.enabled ?? true,
    }))
    .filter(i => i.label && i.href && isSafeUrl(i.href));
}

/** True when the patch carries at least one key (an empty `{}` is a no-op). */
export function hasChromePatch(chrome: DraftChrome | undefined): chrome is DraftChrome {
  return !!chrome && Object.keys(chrome).length > 0;
}

/**
 * `stores.settings` after publishing `patch` over `live`: only the keys the
 * patch carries change, everything else (including legacy footer keys such as
 * `bottomBar`) is preserved. An all-blank menu is ignored, like the classic
 * editor, which refuses to save an empty navigation.
 */
export function applyChromePatch(
  live: unknown,
  patch: DraftChrome | undefined
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...asObject(live) };
  if (!patch) return out;
  if (patch.navMenu === null) delete out.navMenu;
  else if (patch.navMenu) {
    const nav = cleanNav(patch.navMenu);
    if (nav.length > 0) out.navMenu = nav;
  }
  if (patch.footerLinks) {
    const next: Record<string, unknown> = { ...asObject(out.footerLinks) };
    for (const col of FOOTER_COLUMNS) {
      const links = patch.footerLinks[col];
      if (links === null) delete next[col];
      else if (links) next[col] = cleanFooter(links);
    }
    const newsletter = patch.footerLinks.newsletterEnabled;
    if (newsletter === null) delete next.newsletterEnabled;
    else if (newsletter !== undefined) next.newsletterEnabled = newsletter;
    // Merged key by key: a patch that only flips one toggle never drops the rest. A `null` key is removed.
    if (patch.footerLinks.bottomBar) {
      const bar: Record<string, unknown> = { ...asObject(next.bottomBar) };
      for (const [key, value] of Object.entries(patch.footerLinks.bottomBar)) {
        if (value === null) delete bar[key];
        else if (value !== undefined) bar[key] = value;
      }
      if (Object.keys(bar).length > 0) next.bottomBar = bar;
      else delete next.bottomBar;
    }
    if (Object.keys(next).length > 0) out.footerLinks = next;
    else delete out.footerLinks;
  }
  if (patch.utilityBar === null) delete out.utilityBar;
  else if (patch.utilityBar) {
    const next: Record<string, unknown> = { ...asObject(out.utilityBar) };
    const { enabled, links } = patch.utilityBar;
    if (enabled === null) delete next.enabled;
    else if (enabled !== undefined) next.enabled = enabled;
    if (links === null) delete next.links;
    else if (links) next.links = cleanUtility(links);
    if (Object.keys(next).length > 0) out.utilityBar = next;
    else delete out.utilityBar;
  }
  return out;
}

/** A stored link list as the strict draft shape (what rolling back to a snapshot re-applies); unusable rows are dropped. */
function snapshotLinks<K extends 'name' | 'label'>(
  raw: unknown,
  key: K,
  withEnabled = true
): Array<Record<string, string | boolean>> {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap(item => {
    const o = asObject(item);
    const label = typeof o[key] === 'string' ? (o[key] as string).trim() : '';
    const href = typeof o.href === 'string' ? o.href.trim() : '';
    if (!label || label.length > 80 || !href || href.length > 500 || !isSafeUrl(href)) return [];
    const labelAr = typeof o[`${key}Ar`] === 'string' ? (o[`${key}Ar`] as string).trim() : '';
    return [
      {
        [key]: label,
        ...(labelAr && labelAr.length <= 80 ? { [`${key}Ar`]: labelAr } : {}),
        href,
        // the header menu has no per-link switch (its draft schema is strict)
        ...(withEnabled ? { enabled: typeof o.enabled === 'boolean' ? o.enabled : true } : {}),
      },
    ];
  });
}

/**
 * Full snapshot of the editor-managed header / footer content after applying `patch` over the live settings: what a
 * published revision records so a later rollback restores exactly this content (a bare patch only restores the keys that
 * revision changed, and a revision with no chrome edit restored nothing: found 2026-12-16).
 *
 * ABSENT is recorded as an explicit `null` (applying the snapshot removes the key again, so a value a later version set does not
 * survive a restore); `''` is a real value and stays `''`; a list that is set is recorded as the list; an empty menu is `null`.
 * Every bottom-bar key and both utility-bar keys are recorded explicitly. A part that cannot be written down losslessly (a list
 * over the draft caps, a link the draft refuses, a logo outside the media library) is LEFT OUT, so a restore keeps the live value
 * and `isFullChromeSnapshot` says so. Logos are only ever recorded as media-library URLs and a restore never clears one (removal
 * belongs to the Branding tab). Always passes `draftChromeSchema`.
 */
export function snapshotChrome(
  live: unknown,
  patch: DraftChrome | undefined,
  liveLogos: { logo?: string | null; logoAr?: string | null } = {},
  /**
   * Whether a logo URL would still be ACCEPTED when a restore writes it back (the API only takes a media-library URL, or the one
   * that is live already). A logo it refuses is left out: recording it would make every later restore of this revision fail
   * validation. Default: any URL the draft schema holds.
   */
  canRestoreLogo: (url: string) => boolean = () => true
): DraftChrome {
  const merged = applyChromePatch(live, patch);
  const footer = asObject(merged.footerLinks);
  // Every field the draft shape can hold is recorded (see the field table above); one that cannot be written down losslessly is
  // left out. Logos: only a media-library URL is recorded (a restore never clears a logo, so "no logo" is simply not recorded).
  const logos: { logo?: string; logoAr?: string } = {};
  const patched = chromeLogoColumns(patch);
  for (const key of ['logo', 'logoAr'] as const) {
    const stored = typeof liveLogos[key] === 'string' ? (liveLogos[key] as string).trim() : '';
    const value = patched[key] ?? stored;
    if (value !== '' && logoUrlSchema.safeParse(value).success && canRestoreLogo(value))
      logos[key] = value;
  }
  const rawBar = asObject(normalizeStoredBottomBar(footer.bottomBar));
  const bar: Record<string, boolean | string | null> = {};
  for (const key of BOTTOM_BAR_BOOLEAN_KEYS)
    bar[key] = typeof rawBar[key] === 'boolean' ? (rawBar[key] as boolean) : null;
  for (const key of BOTTOM_BAR_TEXT_KEYS)
    bar[key] =
      typeof rawBar[key] === 'string'
        ? (rawBar[key] as string).slice(0, COPYRIGHT_OVERRIDE_MAX)
        : null;
  const utility = asObject(merged.utilityBar);
  const nav = fittingLinks(merged.navMenu, 'label', MAX_NAV_ITEMS, false);
  const columns: Record<string, Array<Record<string, string | boolean>> | null | undefined> = {
    shop: fittingColumn(footer.shop, 'name', MAX_FOOTER_LINKS_PER_COLUMN),
    support: fittingColumn(footer.support, 'name', MAX_FOOTER_LINKS_PER_COLUMN),
    company: fittingColumn(footer.company, 'name', MAX_FOOTER_LINKS_PER_COLUMN),
  };
  const utilityLinks = fittingColumn(utility.links, 'label', MAX_UTILITY_LINKS);
  const out: DraftChrome = {
    ...logos,
    footerLinks: {
      // A column that does not fit the draft shape LOSSLESSLY is left out (never cut): a restore then leaves the live column
      // alone and `isFullChromeSnapshot` says the content was not fully restored.
      ...(columns.shop !== undefined ? { shop: columns.shop } : {}),
      ...(columns.support !== undefined ? { support: columns.support } : {}),
      ...(columns.company !== undefined ? { company: columns.company } : {}),
      // absent -> null (the key is removed again); the storefront reads an absent switch as "on"
      newsletterEnabled:
        typeof footer.newsletterEnabled === 'boolean' ? footer.newsletterEnabled : null,
      // every bottom-bar key is explicit: null removes a key a later version set, '' stays ''
      bottomBar: bar,
    } as NonNullable<DraftChrome['footerLinks']>,
  };
  // absent (or an empty menu) -> null, so a restore removes a menu a later version added
  if (nav) out.navMenu = nav.length > 0 ? (nav as unknown as DraftNavItem[]) : null;
  out.utilityBar = {
    enabled: typeof utility.enabled === 'boolean' ? utility.enabled : null,
    // left out when the list does not fit (then the snapshot is not full)
    ...(utilityLinks !== undefined ? { links: utilityLinks as DraftUtilityLink[] | null } : {}),
  };
  return out;
}

/** A footer column / utility list: `null` = absent, `[]` stays `[]`, `undefined` = does not fit the draft shape losslessly. */
function fittingColumn<K extends 'name' | 'label'>(
  raw: unknown,
  key: K,
  max: number
): Array<Record<string, string | boolean>> | null | undefined {
  if (raw === undefined || raw === null) return null;
  return fittingLinks(raw, key, max);
}

/**
 * A stored link list as the draft shape, but ONLY when that loses nothing: every row valid and the list within `max`.
 * `undefined` = it does not fit (more rows than the draft allows, a label or link the draft refuses), so the caller leaves the
 * part out of the snapshot instead of recording a shortened copy that a restore would write back as if it were whole.
 */
function fittingLinks<K extends 'name' | 'label'>(
  raw: unknown,
  key: K,
  max: number,
  withEnabled = true
): Array<Record<string, string | boolean>> | undefined {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) return undefined;
  const kept = snapshotLinks(raw, key, withEnabled);
  return kept.length === raw.length && kept.length <= max ? kept : undefined;
}

/**
 * True for a snapshot taken by `snapshotChrome` that holds EVERY part (header menu, the three footer columns, the newsletter
 * switch, all seven bottom-bar keys, both utility-bar keys): restoring it puts back everything. A part that did not fit the draft
 * shape is missing from it, and so is a revision from before snapshots recorded absent values (no nulls: "not recorded").
 *
 * Logos: a restore never clears one. So a logo the snapshot does not hold only keeps the snapshot full when the store has no such
 * logo to leave behind (`liveLogos` = the store's logo columns at restore time).
 */
export function isFullChromeSnapshot(
  chrome: DraftChrome | undefined,
  liveLogos: { logo?: string | null; logoAr?: string | null }
): boolean {
  const f = chrome?.footerLinks;
  if (!chrome || !f) return false;
  for (const key of ['logo', 'logoAr'] as const) {
    const held = typeof chrome[key] === 'string' && chrome[key] !== '';
    const live = typeof liveLogos[key] === 'string' && liveLogos[key]!.trim() !== '';
    if (!held && live) return false;
  }
  const bar = f.bottomBar;
  const u = chrome.utilityBar;
  return (
    f.shop !== undefined &&
    f.support !== undefined &&
    f.company !== undefined &&
    f.newsletterEnabled !== undefined &&
    !!bar &&
    [...BOTTOM_BAR_BOOLEAN_KEYS, ...BOTTOM_BAR_TEXT_KEYS].every(k => bar[k] !== undefined) &&
    chrome.navMenu !== undefined &&
    u !== undefined &&
    (u === null || (u.enabled !== undefined && u.links !== undefined))
  );
}

/**
 * The `stores.logo` / `stores.logoAr` COLUMNS a publish writes for `patch`. The logo is not part
 * of `settings`, so it rides the same `stores` update as a column patch. A blank or absent key
 * leaves the live logo alone (there is no clear: the classic Branding tab owns removal).
 */
export function chromeLogoColumns(patch: DraftChrome | undefined): {
  logo?: string;
  logoAr?: string;
} {
  const out: { logo?: string; logoAr?: string } = {};
  for (const key of ['logo', 'logoAr'] as const) {
    const v = clean(patch?.[key]);
    if (v && isSafeUrl(v) && !/^(mailto|tel):/i.test(v)) out[key] = v;
  }
  return out;
}

/**
 * The `draftSettings` shape the storefront chrome already understands
 * (`ShopChrome` prefers it over `store.settings`): the patch laid over the live
 * settings, for the editor canvas only. Unlike `applyChromePatch` it keeps
 * blank rows out too, so the canvas shows what publish would produce.
 */
export function chromePreviewSettings(
  live: unknown,
  patch: DraftChrome | undefined
): Record<string, unknown> | null {
  if (!hasChromePatch(patch)) return null;
  const merged = applyChromePatch(live, patch);
  const out: Record<string, unknown> = {};
  for (const key of ['navMenu', 'footerLinks', 'utilityBar'] as const)
    if (key in patch && merged[key] !== undefined) out[key] = merged[key];
  return out;
}
