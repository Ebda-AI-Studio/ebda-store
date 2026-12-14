import { trialEndText, type LifecycleEmailKind, type TrialEndMethod } from '@ebda/shared';
import { escapeHtml } from './_util';

/**
 * The self-serve lifecycle emails (growth strategy 3.4): setup nudges, trial recap, first-order referral
 * ask. Sent from the platform sender in the Ebda shell (night / gold, never orange). Arabic is Egyptian
 * and addresses no one by gender (imperative plural-neutral phrasing), because the owner's gender is
 * not known. One call to action each. Every email ends with the unsubscribe line; the sending code
 * refuses to send without a link, so the line cannot be dropped by a template edit.
 */
export interface LifecycleEmailData {
  kind: LifecycleEmailKind;
  storeName: string;
  /** Admin deep links resolved by the caller, one per destination. */
  links: {
    products: string;
    payment: string;
    storefront: string;
    billing: string;
    /** The store's home page in the admin, with the setup steps. */
    dashboard: string;
  };
  unsubscribeUrl: string;
  /** trial_recap: carts the abandoned-cart recovery brought back during the trial. */
  recoveredCarts?: number;
  /** trial_recap: orders the shop received / delivered during the trial (cancelled and refunded not counted). */
  ordersReceived?: number;
  ordersDelivered?: number;
  /** trial_recap: whole days left in the trial. */
  daysLeft?: number;
  /** trial_recap: when the trial ends and how the plan is paid; together they decide what happens then. */
  trialEnd?: { method: TrialEndMethod; trialEndsAt: Date };
  /** trial_recap: the store was not opened yet, so the mail says that instead of what the trial did. */
  closed?: boolean;
  /** first_order: Ebda link carrying the referral UTMs. */
  referralUrl?: string;
  /** first_order: the admin page of that order. When set the button opens the order (the referral ask comes later). */
  orderUrl?: string;
  /** Owner-only "send test to myself": the subject says so, so it is never mistaken for the real one. */
  isTest?: boolean;
}

type Lang = 'en' | 'ar';

interface Copy {
  subject: string;
  heading: string;
  body: string[];
  cta: string;
  href: string;
}

/** Arabic count word: 1 «طلب واحد», 2 «طلبين», 3-10 «طلبات», 11+ «طلب». */
const arOrders = (n: number) =>
  n === 1 ? 'طلب واحد' : n === 2 ? 'طلبين' : n <= 10 ? `${n} طلبات` : `${n} طلب`;

/** trial_recap: what the shop did during the trial. Honest when there is nothing: never invents a number. */
function trialDid(d: LifecycleEmailData, ar: boolean): string[] {
  const r = d.ordersReceived ?? 0;
  const dl = Math.min(d.ordersDelivered ?? 0, r);
  const carts = d.recoveredCarts ?? 0;
  const out: string[] = [];
  if (r === 0) {
    out.push(
      ar
        ? 'لسه مفيش طلبات وصلت متجرك خلال التجربة.'
        : 'No orders have reached your store during the trial yet.'
    );
  } else {
    out.push(
      ar
        ? `خلال التجربة وصلك ${arOrders(r)}${dl > 0 ? `، وتم تسليم ${dl}` : '، ولسه مفيش ولا واحد اتسلّم'}.`
        : `During the trial your store received ${r} order${r === 1 ? '' : 's'}${dl > 0 ? ` and delivered ${dl}` : ', none delivered yet'}.`
    );
  }
  if (carts > 0)
    out.push(
      ar
        ? `واسترجاع السلات المتروكة رجّع ${carts} سلة لمتجرك.`
        : `Abandoned-cart recovery also brought ${carts} carts back.`
    );
  return out;
}

const waShare = (text: string) => `https://wa.me/?text=${encodeURIComponent(text)}`;

function copyFor(d: LifecycleEmailData, lang: Lang): Copy {
  const ar = lang === 'ar';
  const name = d.storeName;
  switch (d.kind) {
    case 'add_products':
      return ar
        ? {
            subject: 'أول 3 منتجات في 5 دقايق',
            heading: `متجر ${name} لسه فاضي`,
            body: [
              'المتجر جاهز بس مفيهوش منتجات. ضيف أول 3 منتجات (صورة وسعر وخلاص) وهتلاقي اللينك جاهز تبعته للعملاء.',
              'منتجاتك في ملف إكسيل؟ استوردها كلها مرة واحدة من صفحة المنتجات.',
            ],
            cta: 'ضيف المنتجات',
            href: d.links.products,
          }
        : {
            subject: 'Add your first 3 products in 5 minutes',
            heading: `${name} has no products yet`,
            body: [
              'Your store is ready but empty. Add your first 3 products (a photo and a price is enough) and your link is ready to send to customers.',
              'Are your products in a spreadsheet? Import them all in one go from the products page.',
            ],
            cta: 'Add products',
            href: d.links.products,
          };
    case 'payment_shipping':
      return ar
        ? {
            subject: 'الكاش والشحن جاهزين؟',
            heading: 'راجع الدفع والشحن قبل أول طلب',
            body: [
              'شوف طرق الدفع اللي العميل هيلاقيها، زي الدفع عند الاستلام وإنستاباي، وشغّل اللي يناسبك.',
              'وراجع أسعار الشحن كمان، عشان العميل يشوف السعر الصح وهو بيطلب.',
            ],
            cta: 'راجع طرق الدفع',
            href: d.links.payment,
          }
        : {
            subject: 'Are cash and shipping ready?',
            heading: 'Check payment and shipping before your first order',
            body: [
              'See which payment methods your customers will find, such as cash on delivery and InstaPay, and turn on the ones that suit you.',
              'Check your shipping prices too, so customers see the right price when they order.',
            ],
            cta: 'Check payment methods',
            href: d.links.payment,
          };
    case 'test_order':
      return ar
        ? {
            subject: 'اطلب من متجرك كأنك عميل',
            heading: 'جرّب الطلب بنفسك',
            body: [
              'افتح متجرك على الموبايل واعمل طلب كأنك عميل: اختار منتج، ضيفه للسلة، وكمّل لحد الشحن والدفع.',
              'كده تشوف اللي العميل بيشوفه، وتصلّح أي حاجة قبل ما حد يطلب فعلًا.',
            ],
            cta: 'افتح المتجر',
            href: d.links.storefront,
          }
        : {
            subject: 'Order from your store like a customer',
            heading: 'Try an order yourself',
            body: [
              'Open your store on your phone and place an order like a customer: pick a product, add it to the cart and go through shipping and payment.',
              'You will see what your customers see, and can fix anything before a real order arrives.',
            ],
            cta: 'Open your store',
            href: d.links.storefront,
          };
    case 'share_link':
      return ar
        ? {
            subject: 'حط اللينك في البايو',
            heading: 'متجرك محتاج يتشاف',
            body: [
              'اللينك ده هو متجرك. حطه في البايو على إنستجرام، وابعته على واتساب لأي عميل بيسأل "بكام؟".',
              `<a href="${escapeHtml(d.links.storefront)}">${escapeHtml(d.links.storefront)}</a>`,
            ],
            cta: 'افتح اللينك وانسخه',
            href: d.links.storefront,
          }
        : {
            subject: 'Put your link in your bio',
            heading: 'Your store needs to be seen',
            body: [
              'This link is your store. Put it in your Instagram bio and send it on WhatsApp to anyone who asks "how much?".',
              `<a href="${escapeHtml(d.links.storefront)}">${escapeHtml(d.links.storefront)}</a>`,
            ],
            cta: 'Open the link and copy it',
            href: d.links.storefront,
          };
    case 'trial_recap': {
      const days = d.daysLeft ?? 0;
      const end = d.trialEnd ? [trialEndText(d.trialEnd, lang)] : [];
      return ar
        ? {
            subject: `فاضل ${days} أيام على نهاية التجربة`,
            heading: d.closed
              ? 'متجرك لسه مقفول'
              : (d.ordersReceived ?? 0) > 0
                ? `وصلك ${arOrders(d.ordersReceived ?? 0)} في التجربة`
                : 'التجربة قربت تخلص',
            body: [
              d.closed
                ? 'العملاء لسه مش شايفين متجرك. كمّل التجهيز من لوحة التحكم وافتحه، عشان تجربه قبل ما التجربة تخلص.'
                : trialDid(d, true)[0],
              ...(d.closed ? [] : trialDid(d, true).slice(1)),
              ...end,
            ],
            cta: d.closed ? 'كمّل تجهيز المتجر' : 'افتح صفحة الاشتراك',
            href: d.closed ? d.links.dashboard : d.links.billing,
          }
        : {
            subject: `${days} days left in your trial`,
            heading: d.closed
              ? 'Your store is still closed'
              : (d.ordersReceived ?? 0) > 0
                ? `${d.ordersReceived} order${d.ordersReceived === 1 ? '' : 's'} during your trial`
                : 'Your trial is ending',
            body: [
              d.closed
                ? 'Shoppers cannot see your store yet. Finish the setup in your dashboard and open it, so you can try it before the trial ends.'
                : trialDid(d, false)[0],
              ...(d.closed ? [] : trialDid(d, false).slice(1)),
              ...end,
            ],
            cta: d.closed ? 'Finish the setup' : 'Open billing',
            href: d.closed ? d.links.dashboard : d.links.billing,
          };
    }
    case 'first_order': {
      const link = d.referralUrl ?? '';
      const msg = ar
        ? `جربت ابدأ ستور لمتجري وشغال كويس: ${link}`
        : `I run my store on Ebda Store and it works well: ${link}`;
      if (d.orderUrl) {
        return ar
          ? {
              subject: 'أول طلب وصل!',
              heading: 'مبروك على أول طلب',
              body: [`أول طلب في ${name} وصل. افتحه وأكّده وابدأ في تجهيزه.`],
              cta: 'افتح الطلب وأكّده',
              href: d.orderUrl,
            }
          : {
              subject: 'Your first order is in!',
              heading: 'Congratulations on your first order',
              body: [`The first order in ${name} has arrived. Open it and confirm it.`],
              cta: 'Open and confirm the order',
              href: d.orderUrl,
            };
      }
      return ar
        ? {
            subject: 'أول طلب وصل!',
            heading: 'مبروك على أول طلب',
            body: [
              `أول طلب في ${name} وصل. من هنا وبعدين المتجر بياخد الطلبات لوحده.`,
              'عندك صاحب أو زميل بيبيع أونلاين؟ ابعتله ابدأ ستور.',
            ],
            cta: 'ابعت على واتساب',
            href: waShare(msg),
          }
        : {
            subject: 'Your first order is in!',
            heading: 'Congratulations on your first order',
            body: [
              `The first order in ${name} has arrived. From here your store takes orders by itself.`,
              'Know a friend or colleague who sells online? Send them Ebda Store.',
            ],
            cta: 'Share on WhatsApp',
            href: waShare(msg),
          };
    }
  }
}

export function lifecycleSubject(d: LifecycleEmailData, lang: Lang): string {
  const subject = copyFor(d, lang).subject;
  return d.isTest ? `${lang === 'ar' ? '[تجربة]' : '[Test]'} ${subject}` : subject;
}

export function lifecycleContent(d: LifecycleEmailData, lang: Lang): string {
  const c = copyFor(d, lang);
  const ar = lang === 'ar';
  const unsub = ar
    ? `بتوصلك الرسالة دي لأن عندك متجر على ابدأ ستور. <a href="${escapeHtml(d.unsubscribeUrl)}">إلغاء الاشتراك في رسائل البداية</a>`
    : `You get this because you have a store on Ebda Store. <a href="${escapeHtml(d.unsubscribeUrl)}">Unsubscribe from setup emails</a>`;
  return `
    <h2>${escapeHtml(c.heading)}</h2>
    ${c.body.map(p => `<p>${p.startsWith('<a ') ? p : escapeHtml(p)}</p>`).join('\n    ')}
    <p style="text-align: center; margin: 24px 0;">
      <a href="${escapeHtml(c.href)}" class="button">${escapeHtml(c.cta)}</a>
    </p>
    <p style="font-size:12px;color:#94a3b8;">${unsub}</p>
  `;
}

export const lifecycleTemplate = { subject: lifecycleSubject, content: lifecycleContent };
