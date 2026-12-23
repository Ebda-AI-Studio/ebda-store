import type { Response } from 'express';
import { BRAND } from '@ebda/shared';

/**
 * Where a shopper lands when they come back from a payment and no shop is recognised. The platform host serves no
 * checkout page, so a redirect there was a 404; a 404 after paying reads as "try again". No shop or order data, no
 * script, no link to pay. Bilingual, Arabic first: the shop's language is unknown here.
 */
const CSP =
  "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'";

const HTML = `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>بنراجع عملية الدفع · Checking your payment</title>
<style>body{margin:0;background:${BRAND.colors.night};color:#f5f1ea;font:16px/1.7 Tahoma,Arial,sans-serif;display:grid;place-items:center;min-height:100vh;padding:24px;box-sizing:border-box}
main{max-width:420px;text-align:center}h1{font-size:20px;color:${BRAND.colors.lift}}p{color:#d9d3c7}</style></head>
<body><main>
<h1>بنراجع عملية الدفع</h1>
<p>لسه متأكدناش من الدفع. متدفعش تاني قبل ما تتأكد من المتجر اللي طلبت منه.</p>
<div lang="en" dir="ltr"><h1>Checking your payment</h1>
<p>We have not confirmed your payment yet. Do not pay again before checking with the shop you ordered from.</p></div>
</main></body></html>`;

export function sendPaymentUnconfirmed(res: Response): void {
  res.status(200).setHeader('Content-Security-Policy', CSP);
  res.setHeader('Cache-Control', 'no-store');
  res.type('html').send(HTML);
}
