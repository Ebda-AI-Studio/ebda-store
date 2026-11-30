// The pure half of seed-home-do.mjs (Ruling DEMO-SEED-DO-1): build a demo home from the store's current state, compare,
// write through the Worker's operator channel and read it back. No Node-only import, so the workerd test
// (apps/api/workers-test/demo-home.test.ts) runs exactly this code against a real StoreDO.

/** JSON with sorted keys, so two documents compare by content, not key order. */
export function stableJson(v) {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.keys(v)
      .filter(k => v[k] !== undefined)
      .sort()
      .map(k => `${JSON.stringify(k)}:${stableJson(v[k])}`)
      .join(',')}}`;
  return JSON.stringify(v);
}

/** The page's own content: the read side overlays the store's live site settings onto `siteSettings`. */
const pageBody = d => stableJson({ sections: d.sections, sectionGroups: d.sectionGroups });
const visibleTypes = d => (d.sections ?? []).filter(s => !s.hidden).map(s => s.type);

/**
 * Build `spec`'s demo home from the store's state (the Worker's GET). `assets` = { img(file), video }.
 * `unchanged` = the published page already holds exactly this content.
 */
export function buildDemoHome(spec, state, assets) {
  const definition = spec.buildHome(state.definition, {
    img: assets.img,
    video: assets.video,
    videoMobile: assets.videoMobile ?? null,
    productIdBySlug: new Map(Object.entries(state.productIdBySlug ?? {})),
  });
  const unchanged =
    state.source === 'published' && pageBody(definition) === pageBody(state.definition);
  return {
    definition,
    unchanged,
    before: visibleTypes(state.definition),
    after: visibleTypes(definition),
  };
}

/**
 * Seed one demo home. `http(method, path, body?)` returns the Worker's `data` or throws; `demoSlugs` is the allow-list
 * (the five showroom slugs). Dry run unless `apply`. Returns { slug, status, line }.
 */
export async function seedOne(spec, { http, apply, assets, demoSlugs }) {
  if (!demoSlugs.has(spec.slug)) throw new Error(`refused: ${spec.slug} is not a demo store`);
  const path = `/api/v1/internal/demo-home/${spec.slug}`;
  const state = await http('GET', path);
  const plan = buildDemoHome(spec, state, assets);
  const head = `${spec.slug} (${state.storeId}, look ${state.look}) rev ${state.rev} [${state.source}]`;
  if (plan.unchanged) return { slug: spec.slug, status: 'unchanged', line: `${head}: unchanged` };
  const added = [...new Set(plan.after.filter(t => !plan.before.includes(t)))];
  const diff = `${plan.before.length} -> ${plan.after.length} visible sections${added.length ? `, adds ${added.join(', ')}` : ''}`;
  if (!apply)
    return { slug: spec.slug, status: 'would-change', line: `${head}: WOULD publish (${diff})` };
  const put = await http('PUT', path, { baseRev: state.rev, definition: plan.definition });
  const after = await http('GET', path);
  if (!buildDemoHome(spec, after, assets).unchanged)
    throw new Error(
      `${spec.slug}: published rev ${put.rev} but the read-back differs from the built home`
    );
  return {
    slug: spec.slug,
    status: 'published',
    line: `${head}: published rev ${put.rev} (${diff}), read back OK`,
  };
}

/**
 * Point a demo store's catalogue photo urls (product photos, swatches, category images) at the hashed files of `manifest`
 * (Ruling DEMO-REGEN-1). `base` = the template's prod asset base, `resolve(name)` = hashed file of a logical name.
 * A row whose url is not `<base>/<name>` (or an older hash of it) is left alone. Dry run unless `apply`.
 * Returns { slug, status, updates, line }.
 */
export async function seedImages(spec, { http, apply, base, resolve, logicalName, demoSlugs }) {
  if (!demoSlugs.has(spec.slug)) throw new Error(`refused: ${spec.slug} is not a demo store`);
  const path = `/api/v1/internal/demo-home/${spec.slug}/images`;
  const state = await http('GET', path);
  // A live row naming a file the manifest does not know is reported and left alone; it never blocks the other rows.
  const target = url => {
    if (!url.startsWith(`${base}/`)) return null;
    const name = logicalName(url.slice(base.length + 1));
    if (!name) return null;
    try {
      return { to: `${base}/${resolve(name)}` };
    } catch {
      return { unmapped: name };
    }
  };
  const updates = [];
  const unmapped = new Set();
  for (const r of state.rows) {
    const t = target(r.url);
    if (!t) continue;
    if (t.unmapped) unmapped.add(t.unmapped);
    else if (t.to !== r.url) updates.push({ kind: r.kind, id: r.id, from: r.url, to: t.to });
  }
  const un = unmapped.size ? `; unmapped (left unchanged): ${[...unmapped].sort().join(', ')}` : '';
  const head = `${spec.slug}: ${state.rows.length} photo urls`;
  if (updates.length === 0)
    return {
      slug: spec.slug,
      status: 'unchanged',
      updates,
      unmapped: [...unmapped],
      line: `${head}: unchanged${un}`,
    };
  if (!apply)
    return {
      slug: spec.slug,
      status: 'would-change',
      updates,
      unmapped: [...unmapped],
      line: `${head}: WOULD repoint ${updates.length}${un}`,
    };
  for (let i = 0; i < updates.length; i += 200)
    await http('PUT', path, { updates: updates.slice(i, i + 200) });
  const after = await http('GET', path);
  const left = after.rows.filter(r => {
    const t = target(r.url);
    return t && t.to && t.to !== r.url;
  });
  if (left.length)
    throw new Error(`${spec.slug}: ${left.length} photo urls still stale after the rewrite`);
  return {
    slug: spec.slug,
    status: 'updated',
    updates,
    unmapped: [...unmapped],
    line: `${head}: repointed ${updates.length}, read back OK${un}`,
  };
}

/** `http` for seedOne over fetch, with the operator bearer. */
export function httpClient(apiUrl, token, fetchImpl = fetch) {
  return async (method, path, body) => {
    const res = await fetchImpl(apiUrl.replace(/\/$/, '') + path, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || j.success === false)
      throw new Error(
        `${method} ${path}: HTTP ${res.status} ${j.error?.code ?? ''} ${j.error?.message ?? ''} ${
          j.error?.details ? JSON.stringify(j.error.details).slice(0, 600) : ''
        }`.trim()
      );
    return j.data;
  };
}
