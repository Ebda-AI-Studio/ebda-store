import { DEMO_STORES, egp } from '../lib/demo-stores';
import { STUDIO_HOME } from '../lib/studio-home';
import type { Locale } from '../lib/site';
import { EXAMPLE_ORDER_NO } from './WaChatVisual';

/**
 * The merchant's view of an InstaPay receipt a customer uploaded, drawn as real HTML (never a screenshot of a demo store) and
 * labelled as an example. It states what the product really does (`computeReceiptFlags`): the AI reads the receipt, the amount and the
 * receiver are compared with the order and the store's own account, anything off is flagged, and a person approves (nothing activates on
 * a receipt alone). The order is the same example order as the WhatsApp message beside it (same demo store, same total).
 */
export function ReceiptVisual({ locale }: { locale: Locale }) {
  const c = STUDIO_HOME[locale].how.receipt;
  const store = DEMO_STORES.dahab;
  const total = store.products[1].price + store.products[3].price;
  const rows: [string, string][] = [
    [c.order, `#${EXAMPLE_ORDER_NO}`],
    [c.amount, egp(locale, total)],
    [c.receiver, c.receiverOk],
  ];
  return (
    <figure className="rc-visual">
      <div className="rc" role="group" aria-label={c.label}>
        <p className="rc-head">{c.title}</p>
        <dl className="rc-rows">
          {rows.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        <p className="rc-ok">
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">
            <path
              d="M5 12.5l4.5 4.5L19 7.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <span>{c.status}</span>
        </p>
        <p className="rc-action" aria-hidden="true">
          <span>{c.action}</span>
        </p>
      </div>
      <figcaption className="muted small">{c.caption}</figcaption>
    </figure>
  );
}
