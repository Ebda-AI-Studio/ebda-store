import { EXAMPLE_ORDER } from '../lib/example-order';
import { STUDIO_HOME } from '../lib/studio-home';
import type { Locale } from '../lib/site';

/**
 * The two ends of the example InstaPay order, drawn as real HTML (never a screenshot of a demo store) and labelled as an example.
 * `PayVisual`: what the customer sees after choosing InstaPay (the exact amount, the order number, then a receipt upload; that is what
 * the checkout's InstaPay card shows). `ReceiptVisual`: what the merchant sees: the AI read the receipt, the amount and the receiver are
 * compared with the order and the store's own account, anything off is flagged, and a person approves (`computeReceiptFlags`; nothing
 * activates on a receipt alone). Both use the one example order (`EXAMPLE_ORDER`).
 */
function Check() {
  return (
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
  );
}

export function PayVisual({ locale }: { locale: Locale }) {
  const h = STUDIO_HOME[locale].how;
  const c = h.pay;
  return (
    <figure className="rc-visual">
      <figcaption className="rc-who">{c.who}</figcaption>
      <div className="rc" role="group" aria-label={c.label}>
        <p className="rc-head">
          {c.title}
          <span className="ex-tag">{h.tag}</span>
        </p>
        <dl className="rc-rows">
          <div>
            <dt>{c.amount}</dt>
            <dd>{EXAMPLE_ORDER.money(locale)}</dd>
          </div>
          <div>
            <dt>{c.order}</dt>
            <dd>#{EXAMPLE_ORDER.no}</dd>
          </div>
        </dl>
        <p className="rc-hint">{c.hint}</p>
        <p className="rc-action rc-action-quiet" aria-hidden="true">
          <span>{c.action}</span>
        </p>
      </div>
    </figure>
  );
}

export function ReceiptVisual({ locale }: { locale: Locale }) {
  const h = STUDIO_HOME[locale].how;
  const c = h.receipt;
  const rows: [string, string][] = [
    [c.order, `#${EXAMPLE_ORDER.no}`],
    [c.amount, EXAMPLE_ORDER.money(locale)],
    [c.receiver, c.receiverOk],
  ];
  return (
    <figure className="rc-visual">
      <figcaption className="rc-who">{h.receiptWho}</figcaption>
      <div className="rc" role="group" aria-label={c.label}>
        <p className="rc-head">
          {c.title}
          <span className="ex-tag">{h.tag}</span>
        </p>
        <dl className="rc-rows">
          {rows.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        <p className="rc-ok">
          <Check />
          <span>{c.status}</span>
        </p>
        <p className="rc-action" aria-hidden="true">
          <span>{c.action}</span>
        </p>
      </div>
      <p className="muted small rc-caption">{c.caption}</p>
    </figure>
  );
}
