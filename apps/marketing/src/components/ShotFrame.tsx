type Store = 'dahab' | 'qamar' | 'souq' | 'jasmine' | 'lamma';

/**
 * A real screenshot of a real demo store in a minimal hairline frame: 1px border, small radius, no device bezel (Ruling MKT-DESIGN-V2).
 * Sharp by construction: captured at device scale 2 (desktop 2560x1520) and 3 (phone 1170x2100), served as srcset (1x/2x desktop,
 * 2x/3x phone crop) in WebP with a JPEG fallback, never displayed above its intrinsic size / DPR (`.shot img` has no upscaling).
 * Below 700px the phone crop is used, so a phone never gets a shrunken desktop screenshot.
 */
// pq-allow(unused-export): consumed by the home, /store and vertical pages in the stacked MKT-1130 PRs
export function ShotFrame({
  store: storeProp,
  kind: kindProp,
  name,
  alt,
  caption,
  eager = false,
  sizes = '(min-width: 1280px) 620px, 50vw',
}: {
  store?: Store;
  kind?: 'hero' | 'grid';
  /** shorthand for store + kind, e.g. "dahab-hero" (the first build's prop; w/h are no longer needed and ignored) */
  name?: `${Store}-${'hero' | 'grid'}`;
  w?: number;
  h?: number;
  alt: string;
  caption?: string;
  /** the LCP image of a page loads eagerly at high priority */
  eager?: boolean;
  /** displayed width on desktop (keep it at or below 1280 so the 2560 file stays 2x) */
  sizes?: string;
}) {
  const [nStore, nKind] = (name ?? '').split('-') as [Store, 'hero' | 'grid'];
  const store = storeProp ?? nStore;
  const kind = kindProp ?? nKind;
  const d = `/shots/${store}-${kind}`;
  const m = `/shots/${store}-m-${kind}`;
  return (
    <figure className="shot">
      <picture>
        <source
          media="(max-width: 700px)"
          type="image/webp"
          srcSet={`${m}-390.webp 390w, ${m}-780.webp 780w, ${m}-1170.webp 1170w`}
          sizes="calc(100vw - 32px)"
        />
        <source
          type="image/webp"
          srcSet={`${d}-1280.webp 1280w, ${d}-2560.webp 2560w`}
          sizes={sizes}
        />
        <img
          src={`${d}-1280.jpg`}
          width={1280}
          height={760}
          alt={alt}
          decoding="async"
          loading={eager ? 'eager' : 'lazy'}
          {...(eager ? ({ fetchPriority: 'high' } as object) : {})}
        />
      </picture>
      {caption && <figcaption>{caption}</figcaption>}
    </figure>
  );
}
