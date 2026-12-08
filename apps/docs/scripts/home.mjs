// The docs home, Arabic and English: connecting an AI assistant comes first (Ruling SITES-TECH-ROLLOUT-1), then the API pages.
// The tool names, the six hours and the "no key" facts are those of apps/api/src/mcp/tools/{catalog,cart}.tools.ts.
import { esc, renderTopics } from '@ebda/site-kit/build/shell';

const API = 'https://api.ebda.app/api/v1';

const CONFIG = `{
  "mcpServers": {
    "my-store": {
      "type": "http",
      "url": "${API}/mcp/STORE"
    }
  }
}`;

const CALL = `curl ${API}/mcp/STORE \\
  -H "content-type: application/json" \\
  -H "accept: application/json, text/event-stream" \\
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/call",
    "params": {
      "name": "create_checkout_link",
      "arguments": {
        "items": [
          { "productId": "PRODUCT_ID", "quantity": 1 }
        ]
      }
    }
  }'`;

const ADMIN = `POST ${API}/mcp/admin/STORE
x-merchant-key: YOUR_KEY`;

const COPY = {
  ar: {
    h1: 'وصّل مساعد ذكاء اصطناعي بمتجر على ابدأ ستور.',
    intro:
      'المتجر بيرد على المساعد من عنوان واحد بنظام MCP. المساعد بيدوّر في المنتجات ويجهّز رابط الدفع، والعميل هو اللي بيأكّد الطلب.',
    configLabel: 'إعداد المساعد',
    configNote:
      'حط مكان STORE الاسم المختصر للمتجر. مش محتاج مفتاح. لو العنوان رد بـ 404، يبقى الاسم غلط أو الخاصية مقفولة في المتجر.',
    toolsH: 'المساعد يقدر يعمل إيه من غير مفتاح',
    tools: [
      ['search_products', 'بيدوّر في منتجات المتجر بالعربي أو الإنجليزي.'],
      ['get_product', 'بيجيب تفاصيل منتج واحد: المقاسات أو الأنواع، والسعر، والمتاح منه.'],
      [
        'create_checkout_link',
        'بيجهّز رابط دفع للعميل. العميل بيفتحه، ويشوف الإجمالي بالتوصيل، ويختار طريقة الدفع ويأكّد.',
      ],
    ],
    linkH: 'اطلب رابط دفع',
    linkP:
      'الرد فيه الرابط في checkoutUrl. الرابط شغّال 6 ساعات ومش بيحجز مخزون، والمتجر هو اللي بيحدد السعر وقت ما العميل يفتحه.',
    adminH: 'مساعد لصاحب المتجر',
    adminP:
      'للمتجر عنوان تاني لصاحبه، وده محتاج مفتاح تاجر. المفتاح للقراءة بس، إلا لو إنت اديته صلاحيات أكتر وقت ما عملته.',
    adminLink: 'إزاي تعمل مفتاح تاجر وتلغيه',
    apiH: 'واجهة برمجة ابدأ ستور',
    chatH: 'ابدأ شات',
  },
  en: {
    h1: 'Connect an AI assistant to an Ebda Store shop.',
    intro:
      'A shop answers assistants at one MCP address. The assistant searches the products and prepares a checkout link; the shopper confirms the order.',
    configLabel: 'Assistant settings',
    configNote:
      'Replace STORE with the short name of the shop. No key is needed. A 404 means the name is wrong or the shop has this switched off.',
    toolsH: 'What an assistant can do without a key',
    tools: [
      ['search_products', 'Searches the shop’s products in Arabic or English.'],
      ['get_product', 'Reads one product in full: its variants, price and availability.'],
      [
        'create_checkout_link',
        'Prepares a checkout link. The shopper opens it, sees the total with delivery, chooses how to pay and confirms.',
      ],
    ],
    linkH: 'Ask for a checkout link',
    linkP:
      'The answer carries the link in checkoutUrl. It works for 6 hours and reserves no stock; the shop sets the price when the shopper opens it.',
    adminH: 'An assistant for the shop owner',
    adminP:
      'The owner has a second address, and that one needs a merchant key. A key is read only unless you give it more scopes when you create it.',
    adminLink: 'Create and revoke merchant keys',
    apiH: 'Ebda Store API',
    chatH: 'Ebda Chat',
  },
};

const pre = (code, label) =>
  `<pre tabindex="0" role="region" aria-label="${esc(label)}"><code>${esc(code)}</code></pre>`;

/**
 * @param {{lang:'ar'|'en', proseHtml:string, api:{href:string,title:string,text:string}[], chat:{href:string,title:string,text:string}[]}} p
 * @returns {{title:string, hero:string, main:string, headings:{text:string}[]}}
 */
export function renderDocsHome({ lang, proseHtml, api, chat }) {
  const c = COPY[lang];
  const keys = `${lang === 'ar' ? '/ar' : ''}/authentication/`;
  const hero = `<div class="band band-dark"><div class="wrap band-split"><div><h1>${esc(c.h1)}</h1><p>${esc(c.intro)}</p></div><div class="band-code">${pre(CONFIG, c.configLabel)}<p>${esc(c.configNote)}</p></div></div></div>`;
  const main = `<section class="group ebda-tech" aria-labelledby="tools"><h2 id="tools">${esc(c.toolsH)}</h2><ul class="ebda-rules">${c.tools
    .map(([name, text]) => `<li><h3><code>${name}</code></h3><p>${esc(text)}</p></li>`)
    .join('')}</ul></section>
<section class="group split" aria-labelledby="checkout-link"><div><h2 id="checkout-link">${esc(c.linkH)}</h2><p>${esc(c.linkP)}</p></div>${pre(CALL, c.linkH)}</section>
<section class="group split" aria-labelledby="owner"><div><h2 id="owner">${esc(c.adminH)}</h2><p>${esc(c.adminP)}</p><p><a class="tap" href="${keys}">${esc(c.adminLink)}</a></p></div>${pre(ADMIN, c.adminH)}</section>
<section class="group" aria-labelledby="topics"><h2 id="topics">${esc(c.apiH)}</h2><div class="prose home-prose">${proseHtml}</div>${renderTopics(api)}</section>
<section class="group" aria-labelledby="p-whatsapp"><h2 id="p-whatsapp">${esc(c.chatH)}</h2>${renderTopics(chat)}</section>`;
  return {
    title: c.h1,
    hero,
    main,
    headings: [c.toolsH, c.linkH, c.adminH, c.apiH, c.chatH].map(text => ({ text })),
  };
}
