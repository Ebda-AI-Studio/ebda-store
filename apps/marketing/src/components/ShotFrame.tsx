/** A real screenshot of a real demo store in a minimal hairline frame: 1px border, small radius, no device bezel (Ruling MKT-DESIGN-V2). */
// pq-allow(unused-export): consumed by the home, /store and vertical pages in the stacked MKT-1130 PRs
export function ShotFrame({
  name,
  alt,
  w,
  h,
  caption,
  eager = false,
}: {
  /** file in public/shots without extension */
  name: 'dahab-hero' | 'dahab-grid' | 'qamar-hero' | 'qamar-grid';
  alt: string;
  w: number;
  h: number;
  caption?: string;
  /** the LCP image of a page loads eagerly at high priority */
  eager?: boolean;
}) {
  return (
    <figure className="shot">
      <img
        src={`/shots/${name}.webp`}
        width={w}
        height={h}
        alt={alt}
        decoding="async"
        loading={eager ? 'eager' : 'lazy'}
        {...(eager ? ({ fetchPriority: 'high' } as object) : {})}
      />
      {caption && <figcaption>{caption}</figcaption>}
    </figure>
  );
}
