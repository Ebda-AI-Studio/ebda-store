import { EXAMPLE_ORDER } from '../lib/example-order';
import { STUDIO_HOME } from '../lib/studio-home';
import type { Locale } from '../lib/site';

/**
 * The hero's example store, drawn in HTML so a shop owner SEES a store in the first screen: a phone-shaped hairline frame (no device
 * bezel, DESIGN.md "product visuals"), a shop header, one product with its price in EGP and an order button. Never a demo-store
 * screenshot and no stock photo: the product picture is a few strokes of SVG on a quiet tile. Illustrative and inert, so it is one
 * labelled image to assistive tech, and it is the same example order as the payment screens in "شوف إزاي بيشتغل" (`EXAMPLE_ORDER`).
 */
export function StoreVisual({ locale }: { locale: Locale }) {
  const c = STUDIO_HOME[locale].how.storefront;
  return (
    <figure className="sv">
      <div
        className="sv-phone"
        role="img"
        aria-label={`${c.label}: ${EXAMPLE_ORDER.storeName(locale)}, ${c.product}, ${EXAMPLE_ORDER.money(locale)}`}
      >
        <div className="sv-bar" aria-hidden="true">
          <span className="sv-shop">{EXAMPLE_ORDER.storeName(locale)}</span>
          <span className="ex-tag">{STUDIO_HOME[locale].how.tag}</span>
          <svg viewBox="0 0 24 24" width="22" height="22" focusable="false">
            <path
              d="M6 8h12l-1 11H7zM9 8a3 3 0 0 1 6 0"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>
        <div className="sv-pic" aria-hidden="true">
          <svg viewBox="0 0 120 90" focusable="false">
            <ellipse
              cx="60"
              cy="58"
              rx="26"
              ry="22"
              fill="none"
              stroke="currentColor"
              strokeWidth="4"
            />
            <path
              d="M52 30l8-10 8 10-8 8z"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinejoin="round"
            />
          </svg>
        </div>
        <div className="sv-info" aria-hidden="true">
          <p className="sv-name">{c.product}</p>
          <p className="sv-price">{EXAMPLE_ORDER.money(locale)}</p>
          <p className="sv-btn">
            <span>{c.order}</span>
          </p>
          <p className="sv-pay">{c.pay}</p>
        </div>
      </div>
      <figcaption className="muted small">{c.caption}</figcaption>
    </figure>
  );
}
