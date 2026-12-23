/**
 * What one publish writes to the store row, value by value, so an interrupted publish can be finished without
 * replacing anything that changed afterwards.
 *
 * Promoting a revision and writing the live store row are two writes. Before the second one, the revision records
 * `publishBase`: for every value this publish changes, a hash of the value it replaces. It is removed once the store
 * row is written. A later press that finds it writes a value only where the store still holds the replaced one.
 */
import { createHash } from 'node:crypto';
import {
  ALL_PAGE_OWNED_KEYS,
  PAGE_OWNED_SETTING_KEYS,
  applyChromePatch,
  applyThemePatch,
  applyTypographyPatch,
  chromeLogoColumns,
  definitionToLayout,
  hasChromePatch,
  hasTypographyPatch,
  isSectionPageKind,
  type PageDefinition,
} from '@ebda/shared';

/** The store columns a publish may write. */
interface PublishColumns {
  layoutSettings?: unknown;
  theme?: unknown;
  typography?: unknown;
  settings?: unknown;
  logo?: string | null;
  logoAr?: string | null;
}

const asObject = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {};

/** The columns publishing `definition` writes over `live`, each with its full new value. */
export function publishedColumns(live: PublishColumns, definition: PageDefinition): PublishColumns {
  const current = asObject(live.layoutSettings);
  // A product / collection / cart document writes exactly the layout keys that page owns (Ruling VE-13).
  if (isSectionPageKind(definition.pageKey)) {
    const merged = { ...current };
    for (const k of PAGE_OWNED_SETTING_KEYS[definition.pageKey]) {
      const v = definition.siteSettings[k];
      if (v === undefined) delete merged[k];
      else merged[k] = v;
    }
    return { layoutSettings: merged };
  }
  const layout = definitionToLayout(definition) as unknown as Record<string, unknown>;
  // The keys a product / collection / cart page owns are written only by that page's publish: keep the live value.
  for (const k of ALL_PAGE_OWNED_KEYS) {
    if (current[k] !== undefined) layout[k] = current[k];
    else delete layout[k];
  }
  return {
    layoutSettings: layout,
    ...(definition.theme ? { theme: applyThemePatch(asObject(live.theme), definition.theme) } : {}),
    ...(hasTypographyPatch(definition.typography)
      ? { typography: applyTypographyPatch(live.typography, definition.typography) }
      : {}),
    ...(hasChromePatch(definition.chrome)
      ? {
          settings: applyChromePatch(live.settings, definition.chrome),
          // the logo is a `stores` column, not a setting: same statement
          ...chromeLogoColumns(definition.chrome),
        }
      : {}),
  };
}

/** `column` as named values: one per key, one per typography zone, the font library as one, each logo as one. */
function partsOf(column: keyof PublishColumns, value: unknown): Array<[string, unknown]> {
  if (column === 'logo' || column === 'logoAr') return [[column, value]];
  const o = asObject(value);
  if (column === 'typography')
    return [
      ['typography.fonts', o.fonts],
      ...Object.entries(asObject(o.zones)).map(([k, v]): [string, unknown] => [
        `typography.zones.${k}`,
        v,
      ]),
    ];
  return Object.entries(o).map(([k, v]): [string, unknown] => [`${column}.${k}`, v]);
}

function sorted(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sorted);
  if (!v || typeof v !== 'object') return v;
  const o = v as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(o)
      .sort()
      .map(k => [k, sorted(o[k])])
  );
}

/** A hash of the stored form of a value: absent and `null` are the same, object key order does not count. */
const hashOf = (v: unknown): string =>
  createHash('sha256')
    .update(JSON.stringify(sorted(JSON.parse(JSON.stringify(v ?? null)))))
    .digest('hex')
    .slice(0, 16);

/** For every value publishing `definition` over `live` changes: the hash of what it replaces. */
export function replacedParts(
  live: PublishColumns,
  definition: PageDefinition
): Record<string, string> {
  const next = publishedColumns(live, definition);
  const out: Record<string, string> = {};
  for (const column of Object.keys(next) as Array<keyof PublishColumns>) {
    const before = new Map(partsOf(column, live[column]));
    const after = new Map(partsOf(column, next[column]));
    for (const part of new Set([...before.keys(), ...after.keys()]))
      if (hashOf(before.get(part)) !== hashOf(after.get(part)))
        out[part] = hashOf(before.get(part));
  }
  return out;
}

/**
 * The columns to write to finish publishing `definition`: only the values in `base` that `live` still holds as they
 * were before that publish. `null` when there is nothing to write.
 */
export function unfinishedColumns(
  live: PublishColumns,
  definition: PageDefinition,
  base: Record<string, string>
): PublishColumns | null {
  const target = publishedColumns(live, definition);
  const out: Record<string, unknown> = {};
  for (const column of Object.keys(target) as Array<keyof PublishColumns>) {
    const now = new Map(partsOf(column, live[column]));
    const next = new Map(partsOf(column, target[column]));
    const due = [...new Set([...now.keys(), ...next.keys()])].filter(
      part => base[part] === hashOf(now.get(part)) && base[part] !== hashOf(next.get(part))
    );
    if (due.length === 0) continue;
    if (column === 'logo' || column === 'logoAr') {
      out[column] = target[column];
      continue;
    }
    const value: Record<string, unknown> = { ...asObject(live[column]) };
    let zones: Record<string, unknown> | null = null;
    for (const part of due) {
      const zone = part.startsWith('typography.zones.');
      if (zone) zones ??= { ...asObject(value.zones) };
      const into = zone ? zones! : value;
      const key = part.slice(zone ? 'typography.zones.'.length : column.length + 1);
      const v = next.get(part);
      if (v === undefined) delete into[key];
      else into[key] = v;
    }
    if (zones) value.zones = zones;
    out[column] = value;
  }
  return Object.keys(out).length > 0 ? (out as PublishColumns) : null;
}

/** `document` without the publish marker (never shown to the editor or the storefront). */
export function withoutPublishBase<T>(document: T): T {
  if (!document || typeof document !== 'object' || !('publishBase' in document)) return document;
  const rest = { ...(document as Record<string, unknown>) };
  delete rest.publishBase;
  return rest as T;
}
