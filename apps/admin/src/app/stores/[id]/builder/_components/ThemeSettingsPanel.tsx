'use client';

/**
 * Global theme settings (Shopify `settings_schema`): colours, typography,
 * buttons, spacing — generated from `THEME_SETTINGS_SCHEMA` — plus the font
 * library, the global typography zones and Smart Palette. Everything here is a
 * DRAFT edit (Rulings THEME-DRAFT-1 and VE-4): saving writes ONLY the keys this
 * panel changed into the page draft (`PageDefinition.theme`, via `onSave`);
 * fonts and zones go to `PageDefinition.typography`; resetting a key to the
 * look's default writes a `null` into the draft. Nothing reaches the live store
 * until Publish promotes the draft. `theme` is the effective theme: live + draft.
 * Theme colours are stored as HSL triplets; the colour field speaks hex.
 */
import { Button } from '@/components/ui/Button';
import { useEffect, useRef, useState } from 'react';
import { useLocale } from 'next-intl';
import {
  DEFAULT_THEME,
  THEME_SETTINGS_SCHEMA,
  hexToHsl,
  hslToHex,
  isShown,
  lookTheme,
  overriddenLookKeys,
  traitDefault,
  type DraftTypography,
  type LookDefinition,
  type StoreTheme,
  type TemplateId,
  type ZoneOverride,
} from '@ebda/shared';
import { useT } from '@/i18n/useT';
import { Toggle } from '../../../../../components/Toggle';
import { Disclosure } from '../../../../../components/ui/Disclosure';
import { fieldControlClasses } from '../../../../../components/ui/Field';
import { ColorField } from '../../../../../components/ColorField';
import { SmartPaletteModal } from '../../../../../components/SmartPaletteModal';
import type { FontEntry } from '../../../../../components/section-design/FontsCard';
import { FontsField } from './FontsField';
import { TypographyZonesField } from './TypographyZonesField';
import { borderEditPatch } from './border-input-pairing';
import {
  CORNER_BANDS,
  THEME_PRESETS,
  TIER2_ORDER,
  cornerBandOf,
  matchesQuery,
  placementOf,
  presetIsActive,
  presetPatch,
  type Tier2Id,
} from './theme-panel-model';

export interface EffectiveTypography {
  fonts: FontEntry[];
  zones: Record<string, ZoneOverride | undefined>;
}

/** A typed or switched edit reaches the draft by itself after this quiet moment (3751). */
const PENDING_APPLY_MS = 800;

export function ThemeSettingsPanel({
  theme,
  onSave,
  storeId,
  look = null,
  onResetKey,
  typography,
  onTypography,
  onApplyPalette,
  storeTemplate,
  panelFlush,
  onPendingChange,
}: {
  /** True while the panel holds a value that is not in the draft yet, so the top bar and the leave warning know. */
  onPendingChange?: (pending: boolean) => void;
  /** Filled by the panel: puts a typed edit still waiting in it into the draft now. The editor calls it before Publish. */
  panelFlush?: React.MutableRefObject<() => void>;
  theme: StoreTheme | undefined;
  storeId?: string;
  /** The store's look; null/absent = legacy skin, no override tracking. */
  look?: LookDefinition | null;
  /** Reset one key to the look's default: a draft edit (`null` in the draft theme). True when saved. */
  onResetKey?: (key: string) => Promise<boolean>;
  /** Writes the patch into the draft and resolves true once the draft is saved. */
  onSave: (patch: Partial<StoreTheme>) => Promise<boolean>;
  /** The effective font library and zones (live + the draft patch). */
  typography?: EffectiveTypography;
  /** Merges a typography patch into the draft document. */
  onTypography?: (patch: DraftTypography) => void;
  /** Smart Palette applied: the caller writes section colours and the theme tokens into the draft. */
  onApplyPalette?: (
    palette: Parameters<React.ComponentProps<typeof SmartPaletteModal>['onApply']>[0],
    themeUpdates: Parameters<React.ComponentProps<typeof SmartPaletteModal>['onApply']>[1]
  ) => void;
  storeTemplate?: TemplateId;
}) {
  const t = useT('builder.theme');
  const locale = useLocale();
  const [patch, setPatch] = useState<Partial<StoreTheme>>({});
  const applySeq = useRef(0);
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const current = { ...(theme ?? DEFAULT_THEME), ...patch } as Record<string, unknown>;
  const [resetting, setResetting] = useState<string | null>(null);
  const [resetFailed, setResetFailed] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [openTier, setOpenTier] = useState<Tier2Id | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);
  const overridden = new Set<string>(
    look && theme ? overriddenLookKeys(theme as unknown as Record<string, unknown>, look) : []
  );
  // A reset is a draft edit like any other (Ruling VE-4): the caller writes `null` for the key into the
  // draft theme and saves it; at Publish the key leaves the live theme, so the look's default shows.
  const resetOne = async (key: string) => {
    if (!onResetKey) return;
    setResetting(key);
    setResetFailed(false);
    try {
      if (!(await onResetKey(key))) return setResetFailed(true);
      setPatch(p => {
        const rest = { ...p };
        delete rest[key as keyof StoreTheme];
        return rest;
      });
    } catch {
      setResetFailed(true);
    } finally {
      setResetting(null);
    }
  };
  const set = (key: keyof StoreTheme, value: unknown) => {
    // A paired input colour follows a Borders edit (B1-43 follow-up, border-input-pairing.ts).
    const edit = borderEditPatch(current, key, value);
    setPatch(p => ({ ...p, ...edit }));
    setState('idle');
  };
  const save = async () => {
    setState('saving');
    // Cleared before the write: the choice is in the document as soon as `onSave` is called, so a flush during the write
    // must not send it a second time (that would be a second Undo step).
    setPatch({});
    const ok = await onSave(patch);
    setState(ok ? 'saved' : 'error');
  };
  /**
   * A one-click choice (preset tile, density, corners, font style) goes straight into the draft document, so it is ONE
   * step in the builder's Undo / Redo history (and Cmd+Z). Anything typed but not saved yet rides along in the same step.
   * The choice is in the document the moment `onSave` is called, so a failed save does NOT keep it as a pending edit
   * (it would come back after an Undo, and ride along with the next click): the panel shows the document, says the
   * save failed, and Save retries the draft save without a second history step.
   */
  const applyNow = async (edit: Partial<StoreTheme>) => {
    // A click on what is already shown changes nothing: no history step, no save.
    const shown = { fontFamily: 'default', ...lookBase, ...current } as Record<string, unknown>;
    const unchanged = Object.entries(edit).every(([k, v]) => shown[k] === v);
    if (unchanged && Object.keys(patch).length === 0) return;
    const merged = { ...patch, ...edit };
    const call = ++applySeq.current;
    setPatch({});
    setState('saving');
    const ok = await onSave(merged);
    if (call !== applySeq.current) return; // a newer choice is on its way (or done): it reports the state
    setState(ok ? 'saved' : 'error');
  };

  // Nothing waits for the Save button (3751): a switch applies at once; a list, a colour or typed text goes into the draft
  // after a quiet moment, when focus leaves it, when the panel is closed, and before Publish (`panelFlush`: Safari and
  // Firefox do not move focus to a clicked button, so leaving the control cannot be relied on).
  const flushPending = useRef<() => void>(() => {});
  flushPending.current = () => {
    if (Object.keys(patch).length > 0) void applyNow({});
  };
  if (panelFlush) panelFlush.current = () => flushPending.current();
  const hasPending = Object.keys(patch).length > 0;
  const reportPending = useRef(onPendingChange);
  reportPending.current = onPendingChange;
  useEffect(() => {
    reportPending.current?.(hasPending);
  }, [hasPending]);
  useEffect(() => () => reportPending.current?.(false), []);
  useEffect(() => {
    if (Object.keys(patch).length === 0) return;
    const timer = window.setTimeout(() => flushPending.current(), PENDING_APPLY_MS);
    return () => window.clearTimeout(timer);
  }, [patch]);
  useEffect(
    () => () => {
      flushPending.current();
      if (panelFlush) panelFlush.current = () => {};
    },
    [panelFlush]
  );

  // Only the controls a renderer of this store's template reads (Ruling EP-1); a group left empty is not drawn.
  // `density` scales the look's section rhythm, so only a store with a look is offered it.
  const groups = THEME_SETTINGS_SCHEMA.map(g => ({
    ...g,
    settings: g.settings.filter(
      s => isShown(s, { template: storeTemplate, look: look?.id }) && (s.id !== 'density' || !!look)
    ),
  })).filter(g => g.settings.length > 0);
  const all = groups.flatMap(g => g.settings);
  type Setting = (typeof all)[number];
  const byId = (id: string) => all.find(s => s.id === id);
  const labelOf = (s: Setting) => (locale === 'ar' ? s.labelAr : s.labelEn);
  const lookBase = look ? (lookTheme(look) as Record<string, unknown>) : {};
  const changed = (id: string) => overridden.has(id) || id in patch;
  const hasChanges = Object.keys(patch).length > 0 || overridden.size > 0;
  const isChanged = (s: Setting) => changed(String(s.id));
  const changedDot = (
    <span aria-label={t('changedDot')} className="h-1.5 w-1.5 rounded-full bg-primary" />
  );

  const resetAll = async () => {
    setConfirmAll(false);
    setPatch({});
    setState('idle');
    for (const key of overridden) await resetOne(key);
  };

  /**
   * A colour: the shared ColorField (repo rule: ColorField everywhere), bridged because the theme stores Tailwind HSL
   * triplets ("H S% L%") while the field speaks hex. A brand token (`token:...`) passes through untouched.
   */
  const renderSwatch = (s: Setting) => {
    const v = current[s.id];
    const stored = typeof v === 'string' ? v.trim() : '';
    const shown =
      !stored || stored.startsWith('token:') || stored.startsWith('#') ? stored : hslToHex(stored);
    return (
      <ColorField
        key={s.id}
        label={labelOf(s)}
        value={shown}
        theme={theme}
        showContrastPreview={false}
        onChange={next => {
          // Clear = back to the look's default (a draft reset), never an empty string in the theme.
          if (!next) void resetOne(String(s.id));
          else set(s.id, next.startsWith('#') ? hexToHsl(next) : next);
        }}
      />
    );
  };

  const renderField = (s: Setting) => {
    const label = labelOf(s);
    const v = current[s.id];
    if (s.type === 'color') return renderSwatch(s);
    if (s.type === 'select') {
      // A trait the merchant has not set shows the look's own value; a header chrome key with no look
      // opinion shows "same as the look" until picked.
      const lookValue = s.trait ? traitDefault(String(s.id), look?.id) : undefined;
      const shown =
        typeof v === 'string'
          ? v
          : typeof lookValue === 'string'
            ? lookValue
            : typeof s.default === 'string'
              ? s.default
              : '';
      const hint = locale === 'ar' ? s.hintAr : s.hintEn;
      return (
        <label key={s.id} className="block text-sm">
          <span className="mb-1 block text-xs font-semibold">{label}</span>
          <select
            value={shown}
            onChange={e => set(s.id, e.target.value)}
            className={fieldControlClasses()}
          >
            {shown === '' &&
              (s.trait || s.id === 'headerLogoPlacement' || s.id === 'headerSearch') && (
                <option value="" disabled>
                  {t('inherit')}
                </option>
              )}
            {s.options?.map(o => (
              <option key={String(o.value)} value={String(o.value)}>
                {locale === 'ar' ? o.labelAr : o.labelEn}
              </option>
            ))}
          </select>
          {hint && <span className="mt-1 block text-xs text-muted-foreground">{hint}</span>}
        </label>
      );
    }
    if (s.type === 'checkbox')
      return (
        <div key={s.id} className="space-y-0.5">
          <label className="flex items-center justify-between text-sm">
            <span>{label}</span>
            <Toggle
              checked={typeof v === 'boolean' ? v : s.default === true}
              onChange={on => void applyNow(borderEditPatch(current, s.id, on))}
              label={label}
            />
          </label>
          {(locale === 'ar' ? s.hintAr : s.hintEn) && (
            <p className="text-xs text-muted-foreground">{locale === 'ar' ? s.hintAr : s.hintEn}</p>
          )}
        </div>
      );
    if (s.type === 'text')
      return (
        <label key={s.id} className="block text-sm">
          <span className="mb-1 block text-xs font-semibold">{label}</span>
          <input
            dir="ltr"
            value={typeof v === 'string' ? v : ''}
            onChange={e => set(s.id, e.target.value)}
            className={fieldControlClasses()}
          />
        </label>
      );
    return null;
  };

  /** One setting with its "Edited" badge, reset link and ⌘K anchor. */
  const renderBlock = (s: Setting, control?: React.ReactNode) => {
    const field = (
      <>
        {control ?? renderField(s)}
        {overridden.has(String(s.id)) && (
          <div className="flex items-center gap-2">
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-foreground">
              {t('edited')}
            </span>
            <Button
              variant="link"
              size="sm"
              type="button"
              disabled={resetting !== null}
              aria-label={t('resetOne', { field: labelOf(s) })}
              onClick={() => void resetOne(String(s.id))}
            >
              {t('reset')}
            </Button>
          </div>
        )}
      </>
    );
    // ⌘K anchors (admin-search registry): one literal per control, so the coverage test can find it.
    if (s.id === 'headerLogoPlacement')
      return (
        <div key={s.id} className="space-y-1" data-setting-id="builder.header-logo">
          {field}
        </div>
      );
    if (s.id === 'logoSize')
      return (
        <div key={s.id} className="space-y-1" data-setting-id="builder.header-logo-size">
          {field}
        </div>
      );
    if (s.id === 'headerSearch')
      return (
        <div key={s.id} className="space-y-1" data-setting-id="builder.header-search">
          {field}
        </div>
      );
    if (s.id === 'headerWordmark')
      return (
        <div key={s.id} className="space-y-1" data-setting-id="builder.header-wordmark">
          {field}
        </div>
      );
    if (s.id === 'cardHeart')
      return (
        <div key={s.id} className="space-y-1" data-setting-id="builder.card-heart">
          {field}
        </div>
      );
    if (s.id === 'cardSwatches')
      return (
        <div key={s.id} className="space-y-1" data-setting-id="builder.card-swatches">
          {field}
        </div>
      );
    if (s.id === 'cardTags')
      return (
        <div key={s.id} className="space-y-1" data-setting-id="builder.card-tags">
          {field}
        </div>
      );
    if (s.id === 'gridGutter')
      return (
        <div key={s.id} className="space-y-1" data-setting-id="builder.grid-gutter">
          {field}
        </div>
      );
    if (s.id === 'headingWeight')
      return (
        <div key={s.id} className="space-y-1" data-setting-id="builder.heading-weight">
          {field}
        </div>
      );
    if (s.id === 'priceColour')
      return (
        <div key={s.id} className="space-y-1" data-setting-id="builder.price-colour">
          {field}
        </div>
      );
    if (s.id === 'tabBar')
      return (
        <div key={s.id} className="space-y-1" data-setting-id="builder.tab-bar">
          {field}
        </div>
      );
    if (s.id === 'heroRatio')
      return (
        <div key={s.id} className="space-y-1" data-setting-id="builder.hero-ratio">
          {field}
        </div>
      );
    if (s.id === 'showBrandBadge')
      return (
        <div key={s.id} className="space-y-1" data-setting-id="builder.card-brand-badge">
          {field}
        </div>
      );
    if (s.id === 'showNewBadge')
      return (
        <div key={s.id} className="space-y-1" data-setting-id="builder.card-new-badge">
          {field}
        </div>
      );
    if (s.id === 'showQuickAdd')
      return (
        <div key={s.id} className="space-y-1" data-setting-id="builder.card-quick-add">
          {field}
        </div>
      );
    if (s.id === 'normalizeProductImages')
      return (
        <div key={s.id} className="space-y-1" data-setting-id="builder.card-even-images">
          {field}
        </div>
      );
    if (s.id === 'saleBadgeLegacyCorner')
      return (
        <div key={s.id} className="space-y-1" data-setting-id="builder.card-sale-corner">
          {field}
        </div>
      );
    return (
      <div key={s.id} className="space-y-1">
        {field}
      </div>
    );
  };

  const segmented = (
    s: Setting,
    options: Array<{ id: string; label: string }>,
    active: string | undefined,
    pick: (id: string) => void
  ) =>
    renderBlock(
      s,
      <div role="radiogroup" aria-label={labelOf(s)} className="space-y-1.5" data-feel={s.id}>
        <span className="block text-xs font-semibold">{labelOf(s)}</span>
        <div
          className="grid gap-1"
          style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
        >
          {options.map(o => (
            <button
              key={o.id}
              type="button"
              role="radio"
              aria-checked={active === o.id}
              data-testid={`feel-${s.id}-${o.id}`}
              onClick={() => pick(o.id)}
              className={`min-h-11 rounded-lg border px-2 py-1.5 text-sm ${
                active === o.id
                  ? 'border-primary bg-primary/10 font-semibold text-primary-ink'
                  : 'border-border text-muted-foreground hover:bg-muted'
              }`}
            >
              {o.label}
            </button>
          ))}
        </div>
      </div>
    );

  const renderFeel = () => {
    const out: React.ReactNode[] = [];
    const density = byId('density');
    if (density) {
      const cur = (typeof current.density === 'string' ? current.density : lookBase.density) as
        | string
        | undefined;
      out.push(
        segmented(
          density,
          (density.options ?? []).map(o => ({
            id: String(o.value),
            label: locale === 'ar' ? o.labelAr : o.labelEn,
          })),
          cur,
          id => void applyNow(borderEditPatch(current, 'density', id))
        )
      );
    }
    const radius = byId('borderRadius');
    if (radius) {
      out.push(
        segmented(
          radius,
          CORNER_BANDS.map(b => ({ id: b.id, label: t(`corner.${b.id}`) })),
          cornerBandOf(current.borderRadius),
          id => {
            // the band already shown (any radius inside it) is not a change
            if (id === cornerBandOf(current.borderRadius) && Object.keys(patch).length === 0)
              return;
            void applyNow(
              borderEditPatch(current, 'borderRadius', CORNER_BANDS.find(b => b.id === id)!.write)
            );
          }
        )
      );
    }
    const font = byId('fontFamily');
    if (font) {
      out.push(
        segmented(
          font,
          (font.options ?? []).map(o => ({
            id: String(o.value),
            label: locale === 'ar' ? o.labelAr : o.labelEn,
          })),
          typeof current.fontFamily === 'string' ? current.fontFamily : 'default',
          id => void applyNow(borderEditPatch(current, 'fontFamily', id))
        )
      );
    }
    return out;
  };

  const inTier = (p: string) => all.filter(s => placementOf(String(s.id)) === p);
  const advanced = inTier('advanced');
  const searching = query.trim().length > 0;
  const hits = all.filter(s => matchesQuery(s, query));
  const fontsMatch = /font|type|خط/i.test(query);

  const fontTools =
    typography && onTypography && storeId ? (
      <div className="space-y-4 pt-2">
        <FontsField
          storeId={storeId}
          fonts={typography.fonts}
          onChange={fonts =>
            onTypography({ fonts: fonts as NonNullable<DraftTypography['fonts']> })
          }
        />
        <TypographyZonesField
          zones={typography.zones}
          fonts={typography.fonts}
          theme={theme}
          onChange={(zone, next) =>
            onTypography({ zones: { [zone]: { ...(typography.zones[zone] ?? {}), ...next } } })
          }
          onReset={zone => onTypography({ zones: { [zone]: null } })}
        />
      </div>
    ) : null;

  const tierGroup = (id: Tier2Id) => {
    const items = inTier(id);
    if (items.length === 0) return null;
    const anyChanged = items.some(isChanged);
    return (
      <Disclosure
        key={id}
        testId={`tier2-${id}`}
        open={openTier === id}
        onOpenChange={isOpen => setOpenTier(prev => (isOpen ? id : prev === id ? null : prev))}
        title={t(`tier.${id}`)}
        badge={anyChanged ? changedDot : undefined}
      >
        <div className="space-y-3">{items.map(s => renderBlock(s))}</div>
      </Disclosure>
    );
  };

  return (
    <div
      className="flex h-full flex-col"
      data-testid="theme-settings"
      onBlur={() => flushPending.current()}
    >
      <div className="flex-1 space-y-5 overflow-y-auto p-4">
        <div className="flex items-center gap-2">
          <input
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={t('search')}
            aria-label={t('search')}
            data-testid="theme-search"
            className={fieldControlClasses()}
          />
        </div>
        {hasChanges && (
          <div className="flex items-center justify-between gap-2 text-xs">
            {confirmAll ? (
              <>
                <span>{t('resetAllConfirm')}</span>
                <span className="flex gap-1">
                  <Button
                    variant="link"
                    size="sm"
                    type="button"
                    data-testid="reset-all-yes"
                    onClick={() => void resetAll()}
                    className="font-semibold"
                  >
                    {t('resetAllYes')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    type="button"
                    onClick={() => setConfirmAll(false)}
                    className="text-muted-foreground"
                  >
                    {t('cancel')}
                  </Button>
                </span>
              </>
            ) : (
              <Button
                variant="link"
                size="sm"
                type="button"
                data-testid="reset-all"
                onClick={() => setConfirmAll(true)}
              >
                {t('resetAll')}
              </Button>
            )}
          </div>
        )}
        {searching ? (
          <div className="space-y-3" data-testid="theme-search-results">
            {hits.length === 0 && !fontsMatch && (
              <p className="text-sm text-muted-foreground">{t('searchEmpty')}</p>
            )}
            {hits.map(s => renderBlock(s))}
            {fontsMatch && fontTools}
          </div>
        ) : (
          <>
            <section className="space-y-3" data-testid="theme-quick" aria-label={t('quick')}>
              <div role="group" aria-label={t('presets')} className="grid grid-cols-3 gap-2">
                {THEME_PRESETS.map(p => {
                  const on = presetIsActive(p, current);
                  return (
                    <button
                      data-ui="tile"
                      key={p.id}
                      type="button"
                      aria-pressed={on}
                      data-testid={`preset-${p.id}`}
                      onClick={() => {
                        void applyNow(presetPatch(p));
                      }}
                      className={`min-h-11 space-y-1.5 rounded-lg border p-1.5 text-xs ${on ? 'border-primary bg-primary/10 font-semibold' : 'border-border hover:bg-muted'}`}
                    >
                      <span
                        className="flex h-7 overflow-hidden rounded-md border border-border"
                        aria-hidden="true"
                      >
                        <span className="flex-1" style={{ background: p.background }} />
                        <span className="flex-1" style={{ background: p.primary }} />
                        <span className="flex-1" style={{ background: p.foreground }} />
                      </span>
                      <span className="block truncate">
                        {locale === 'ar' ? p.labelAr : p.labelEn}
                      </span>
                    </button>
                  );
                })}
              </div>
              {onApplyPalette && (
                <div className="space-y-1">
                  <Button
                    variant="outline"
                    type="button"
                    data-testid="smart-palette"
                    onClick={() => setPaletteOpen(true)}
                    className="w-full font-semibold"
                  >
                    {t('smartPalette')}
                  </Button>
                  <p className="text-xs text-muted-foreground">{t('smartPaletteHint')}</p>
                </div>
              )}
              <div className="space-y-1">{inTier('quick-color').map(s => renderBlock(s))}</div>
              <div className="space-y-4">{renderFeel()}</div>
            </section>
            <div className="space-y-2">{TIER2_ORDER.map(tierGroup)}</div>
            <Disclosure testId="theme-advanced" title={t('advanced')}>
              <div className="space-y-3">
                {advanced.map(s => renderBlock(s))}
                {fontTools}
              </div>
            </Disclosure>
          </>
        )}
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-border p-3">
        <span role="status" className="text-xs text-muted-foreground">
          {resetFailed
            ? t('resetError')
            : state === 'saved'
              ? t('saved')
              : state === 'error'
                ? t('error')
                : t('draftNote')}
        </span>
        <Button
          type="button"
          disabled={(Object.keys(patch).length === 0 && state !== 'error') || state === 'saving'}
          onClick={() => void save()}
          className="font-semibold"
        >
          {state === 'saving' ? t('saving') : t('save')}
        </Button>
      </div>
      {onApplyPalette && (
        <SmartPaletteModal
          open={paletteOpen}
          onClose={() => setPaletteOpen(false)}
          theme={theme}
          storeId={storeId}
          storeTemplate={storeTemplate}
          onApply={(palette, updates) => {
            onApplyPalette(palette, updates);
            setPaletteOpen(false);
          }}
        />
      )}
    </div>
  );
}
