/**
 * Egyptian Arabic for the API's refusals that have no other Arabic (ADMIN-ARABIC-366-1222). Without an entry here an Arabic
 * merchant reads only the generic "the request did not go through".
 *
 * A code that says one thing has one sentence. A code that says several things, or whose sentence carries a number or a name,
 * maps the API's English to its Arabic: `{}` in the English is a value, put back in the Arabic as `{0}`, `{1}`.
 *
 * Guard: tests/unit/admin-refusal-arabic.test.ts fails when the API gains a refusal with no entry here.
 */
type RefusalArabic = string | Readonly<Record<string, string>>;

/** One sentence for several English wordings that mean the same thing. */
const same = (arabic: string, ...english: string[]): Record<string, string> =>
  Object.fromEntries(english.map(text => [text, arabic]));

/** A fault in what the screen sent, which the merchant cannot fill in: reload is the step they have. */
const RELOAD = 'حصلت مشكلة في الطلب. حدّث الصفحة وجرّب تاني.';

// ── orders, payments, refunds ───────────────────────────────────────────────────────────────────────────────────────
const ORDERS: Record<string, RefusalArabic> = {
  ALREADY_PAID: same(
    'الطلب ده مدفوع بالفعل. حدّث الصفحة عشان تشوف حالته.',
    'Order is already paid — no need to issue a new link',
    'Order is already marked as paid'
  ),
  ALREADY_REFUNDED: 'مبلغ الدفعة دي اترد كله قبل كده.',
  AREA_NOT_DELIVERABLE: 'التوصيل مش متاح للمنطقة دي. اختار منطقة تانية.',
  EMPTY_CART: 'مفيش منتجات في الطلب. ضيف منتج الأول.',
  INSUFFICIENT_INVENTORY: {
    'Not enough inventory for {}': 'المخزون مش كفاية لـ «{0}». قلّل الكمية أو زوّد المخزون.',
  },
  MINIMUM_ORDER_NOT_MET: {
    'Minimum order value of {} EGP required': 'أقل قيمة للطلب {0} جنيه. زوّد المنتجات.',
  },
  MIN_ORDER_NOT_MET: {
    'Minimum order amount of {} EGP required': 'الكوبون محتاج طلب بـ {0} جنيه على الأقل.',
    'Minimum order amount of {} {} required for this coupon':
      'الكوبون محتاج طلب بـ {0} جنيه على الأقل.',
  },
  MISSING_AREA: 'اختار منطقة التوصيل.',
  MISSING_SESSION: RELOAD,
  MOQ_OVERRIDE_REASON_REQUIRED: 'اكتب سبب تخطي أقل كمية للطلب.',
  STOCK_OVERRIDE_REASON_REQUIRED: 'اكتب سبب عمل الطلب رغم إن المخزون ناقص.',
  COUPON_OVERRIDE_REASON_REQUIRED: 'اكتب سبب تجاوز شروط الكوبون.',
  PERSONALISATION_REQUIRED: {
    'Personalisation is required for: {}': 'فيه بيانات تخصيص ناقصة: {0}. اكتبها وجرّب تاني.',
    'Personalisation text is wrong for {}': 'لازم تكتب التخصيص لـ «{0}». الطلب مش هيتسجل من غيره.',
  },
  PERSONALISATION_TOO_LONG: {
    'Personalisation text is wrong for {}': 'التخصيص بتاع «{0}» طويل. قصّره وجرّب تاني.',
  },
  NO_ITEMS: same(
    'اختار منتج واحد على الأقل.',
    'Order must have at least one item',
    'At least one item or bundle group must be selected for return'
  ),
  NOT_COD: 'الطلب ده مش دفع عند الاستلام.',
  NO_COD_ORDERS: 'مفيش طلبات دفع عند الاستلام تنفع للخطوة دي.',
  NO_EMAIL: 'العميل ملوش إيميل على الطلب ده، فمفيش إيميل هيتبعت.',
  NO_ORDERS: 'اختار طلب واحد على الأقل.',
  TOO_MANY_ORDERS: { 'Print at most {} orders at a time': 'أقصى عدد طلبات للطباعة في المرة: {0}' },
  ORDER_NOT_PAID: 'مفيش دفعة متحصّلة على الطلب ده، فمينفعش يتسجّل إنه مسترد.',
  // the API names the two states by their codes, so they are left out
  INVALID_STATUS_TRANSITION: 'مينفعش تغيّر الطلب للحالة دي. حدّث الصفحة وشوف حالته.',
  NOTIFY_NOT_SUPPORTED: 'بوابة الدفع مش بتبعت الرابط للعميل. انسخ الرابط وابعته بنفسك.',
  PAYMENT_NOT_CONFIGURED:
    'مفيش بوابة دفع متظبطة. ظبّط واحدة من «إعدادات الدفع» وبعدين طلّع رابط الدفع.',
  NO_PAYMENT_RECORD: {
    'No payment record found for this order. Issue a payment link first, then retry.':
      'مفيش دفعة مسجلة للطلب ده. طلّع «رابط الدفع» الأول وبعدين جرّب تاني.',
    'This payment has no provider reference to check':
      'الدفعة دي ملهاش رقم عند بوابة الدفع، فمفيش حاجة نراجعها.',
  },
  NO_REFUND_RECORD: {
    'No refund record found for this order. Issue a refund via provider first, then refresh.':
      'مفيش استرداد مسجل عند بوابة الدفع للطلب ده. اعمل الاسترداد من البوابة الأول وبعدين حدّث.',
    'This payment has no provider reference': 'الدفعة دي ملهاش رقم عند بوابة الدفع.',
  },
  NO_COMPLETED_PAYMENT: {
    'No refundable online payment found for this order. COD orders cannot be refunded via the provider — use the manual "Refunded" status instead.':
      'مفيش دفعة أونلاين ينفع تترد. رجّع الفلوس بنفسك وغيّر حالة الطلب لـ «مُسترد».',
    'Cannot trigger gateway refund: no refundable payment on this order. A cash-on-delivery order has no provider transaction — use a manual refund method.':
      'مفيش دفعة أونلاين ينفع تترد. رجّع الفلوس بنفسك واختار طريقة استرداد يدوي.',
  },
  PAYMENT_NOT_REFUNDABLE: same(
    'الدفعة دي مينفعش تترد من بوابة الدفع. رجّع الفلوس بنفسك واختار طريقة استرداد يدوي.',
    'This payment has no provider transaction and cannot be refunded at the gateway. Use a manual refund method.',
    'This payment has no provider transaction and cannot be refunded at the gateway.'
  ),
  NOT_SUPPORTED: {
    '{} does not support refund status lookup': 'بوابة الدفع دي مش بتسمح بمراجعة حالة الاسترداد.',
  },
  INVALID_STATE: {
    'Payment is not refundable or a refund is already in progress':
      'الدفعة دي مينفعش تترد دلوقتي، أو فيه استرداد شغال عليها. حدّث الصفحة وشوف حالتها.',
    'Payment is not in failed state': 'الدفعة دي مش فاشلة. حدّث الصفحة وشوف حالتها.',
  },
  INVALID_REFUND_AMOUNT: {
    // the limit is what is left of the payment; it arrives in piastres, which no merchant reads, so it is left out
    'Refund must be between 1 and {} piastres':
      'مبلغ الاسترداد لازم يكون أكبر من صفر ومش أكتر من اللي فاضل في الدفعة.',
    'Refund amount must be greater than zero. Omit it to refund the full payment.':
      'مبلغ الاسترداد لازم يكون أكبر من صفر.',
  },
  REFUND_EXCEEDS_REMAINING: 'المبلغ أكبر من اللي فاضل في الدفعة. قلّله وجرّب تاني.',
  INVALID_REFUND_METHOD: {
    "Unknown refund method '{}'. Expected one of: {}.":
      'طريقة الاسترداد دي مش معروفة. اختار طريقة من القائمة.',
  },
  DATE_IN_FUTURE: 'تاريخ الاسترداد لسه ماجاش. اكتب تاريخ النهارده أو قبله.',
  IDEMPOTENCY_KEY_REQUIRED: {
    'This refund needs an Idempotency-Key header (one per refund attempt). Nothing was done.':
      'الاسترداد ما اتعملش. حدّث الصفحة وجرّب تاني.',
    'This purchase needs an Idempotency-Key header': RELOAD,
  },
  INVALID_IDEMPOTENCY_KEY: same(
    RELOAD,
    'Idempotency-Key must be 8-128 of [A-Za-z0-9._:-]',
    'Idempotency-Key must be 8 to 128 characters of letters, digits and . _ : -',
    'A wallet write needs an idempotency key'
  ),
  INSTAPAY_NOT_AVAILABLE: 'إنستاباي مش متاح في المتجر ده. شوف «إعدادات الدفع».',
  RECEIPT_REQUIRED: same(
    'ارفع صورة إيصال إنستاباي.',
    'Upload the InstaPay receipt screenshot to report a payment',
    'Upload the InstaPay receipt screenshot'
  ),
  RECEIPT_IMAGE_DELETED: 'صورة الإيصال مبقتش محفوظة.',
  BAD_SCOPE: RELOAD,
  INVALID_TRANSFER_DATE: 'تاريخ أو وقت التحويل مش صح. راجعه.',
  INVALID_SIGNATURE: RELOAD,
  MISSING_SIGNATURE: RELOAD,
  STORE_MISMATCH: RELOAD,
  WEBHOOK_MALFORMED: RELOAD,
};

// ── returns ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const RETURNS: Record<string, RefusalArabic> = {
  EXCHANGE_CANNOT_REFUND_TO_GATEWAY:
    'الاستبدال مفيهوش رد فلوس. اختار «رصيد المتجر» أو طريقة تانية، أو اقفله كمرتجع.',
  INVALID_BUNDLE_GROUP: {
    'Bundle group {} was not found on this order': 'الباقة دي مش في الطلب. حدّث الصفحة.',
  },
  INVALID_ITEM: { 'Order item {} not found': 'فيه منتج مش موجود في الطلب. حدّث الصفحة.' },
  INVALID_ORDER: 'الطلب ده مينفعش يتعمل له مرتجع.',
  INVALID_QUANTITY: {
    'Quantity must be at least 1': 'الكمية لازم تكون 1 على الأقل.',
    'Quantity exceeds remaining returnable quantity for this item':
      'الكمية أكبر من اللي فاضل ينفع يترجع.',
    'Quantity cannot be negative': 'الكمية مينفعش تكون أقل من صفر.',
  },
  OVERRIDE_NOT_APPLICABLE: 'تعديل مبلغ الاسترداد متاح للمرتجع الجزئي بس.',
  OVERRIDE_OUT_OF_RANGE: 'المبلغ المعدّل لازم يكون من صفر لحد مبلغ الاسترداد الأصلي للمنتج.',
  OVERRIDE_UNKNOWN_ITEM: 'فيه تعديل على منتج مش في المرتجع. حدّث الصفحة.',
  PARTIAL_REFUND_NOTHING_TO_REFUND: 'مفيش مبلغ يترد: كل المنتجات دي اتردت قبل كده في مرتجع تاني.',
};

// A repeated option value, and the database's own duplicate (error-handler.ts), which names its columns in English:
// each column, and each pair, in Arabic.
const COLUMNS: Readonly<Record<string, string>> = {
  SKU: 'كود المنتج (SKU)',
  'URL slug': 'الرابط',
  domain: 'الدومين',
  code: 'الكود',
  barcode: 'الباركود',
  'order number': 'رقم الطلب',
};
const taken = (names: string) =>
  `That ${names} is already used by another record. Choose a different one.`;
const DUPLICATE_VALUE: Record<string, string> = {
  'Value "{}" already exists': 'القيمة «{0}» موجودة بالفعل.',
  'One of the values you entered is already in use. Choose a different one.':
    'فيه قيمة من اللي كتبتها مستخدمة قبل كده. غيّرها وجرّب تاني.',
};
for (const [a, first] of Object.entries(COLUMNS)) {
  DUPLICATE_VALUE[taken(a)] = `${first} ده مستخدم في سجل تاني. اكتب غيره.`;
  for (const [b, second] of Object.entries(COLUMNS)) {
    if (a !== b) {
      DUPLICATE_VALUE[taken(`${a} + ${b}`)] =
        `${first} و${second} مستخدمين في سجل تاني. غيّرهم وجرّب تاني.`;
    }
  }
}

// ── products, variants, bundles, coupons ────────────────────────────────────────────────────────────────────────────
const CATALOG: Record<string, RefusalArabic> = {
  DUPLICATE_BUNDLE_COMPONENT: {
    '"{}" appears twice in this bundle — use the quantity field instead of a second line':
      '«{0}» متكرر في المجموعة. سيب سطر واحد وزوّد الكمية.',
  },
  INVALID_PRODUCT: {
    "A selected product is not in this store's catalogue ({}) — remove it from the bundle":
      'فيه منتج في المجموعة مش في متجرك. شيله من المجموعة.',
  },
  INVALID_VARIANT: {
    '"{}" has no variant {} — pick one of its current variants':
      '«{0}» مفيهوش المتغير ده. اختار متغير من الموجودين.',
    'Each option must have exactly one value': 'اختار قيمة واحدة بس لكل خيار.',
    'Variant {} does not belong to this product': 'المتغير ده مش تبع المنتج. حدّث الصفحة.',
  },
  VARIANT_REQUIRED: {
    '"{}" has variants — pick which variant this bundle includes':
      '«{0}» ليه متغيرات. اختار المتغير اللي في المجموعة.',
    'This product has variants — choose the variant for each purchase order line.':
      'المنتج ده ليه متغيرات. اختار المتغير في كل سطر في أمر الشراء.',
    'This line has no variant but its product has variants. Cancel this purchase order and draft it again per variant.':
      'السطر ده مفيهوش متغير والمنتج ليه متغيرات. ألغي أمر الشراء واعمل واحد جديد لكل متغير.',
  },
  DUPLICATE_OPTION: { 'Option "{}" already exists': 'الخيار «{0}» موجود بالفعل.' },
  DUPLICATE_VALUE,
  DUPLICATE_VARIANT: 'المتغير ده بنفس الخيارات موجود بالفعل.',
  INVALID_OPTION: {
    'Option {} does not belong to this product': 'الخيار ده مش تبع المنتج. حدّث الصفحة.',
  },
  INVALID_OPTION_VALUE: same(
    'القيمة دي مش تبع المنتج. حدّث الصفحة.',
    'Option value does not belong to this product',
    'Invalid option value ID: {}'
  ),
  INVALID_VALUE_ORDER: 'ترتيب القيم ناقص أو متكرر. حدّث الصفحة وجرّب تاني.',
  LAST_VALUE: 'دي آخر قيمة في الخيار. امسح الخيار نفسه بدل القيمة.',
  MAX_OPTIONS_REACHED: 'المنتج ليه 3 خيارات بالكتير.',
  TOO_MANY_VALUES: { 'An option can have at most {} values': 'أقصى عدد قيم للخيار الواحد: {0}' },
  NO_OPTIONS: 'المنتج ملوش خيارات. ضيف خيار الأول.',
  INVALID_DISCOUNT: 'الخصم أكبر من السعر. قلّل الخصم.',
  INVALID_VALUE: {
    'Percentage promotions must be 0-100.': 'نسبة الخصم لازم تكون من 0 لـ 100.',
    'Fixed discount cannot be negative.': 'مبلغ الخصم مينفعش يكون أقل من صفر.',
    'Disabling buy one, get one free requires an explicit discount type and value.':
      'لما توقف عرض «اشتري واحد وخد واحد مجانًا»، لازم تختار نوع الخصم وتحدد قيمته.',
    'Buy one, get one free requires fixed type, zero value and no maximum discount.':
      'عرض «اشتري واحد وخد واحد مجانًا» لازم يكون بخصم ثابت قيمته صفر ومن غير حد أقصى للخصم.',
    'Mixing products while pairing is only available to buy one, get one free.':
      'خيار دمج المنتجات المختلفة بيشتغل بس مع عرض «اشتري واحد وخد واحد مجانًا».',
  },
  COUPON_EXPIRED: 'الكوبون ده انتهت مدته.',
  COUPON_LIMIT_REACHED: 'الكوبون وصل لأقصى عدد استخدام.',
  COUPON_NEEDS_CONTACT: 'الكوبون ده محدود لكل عميل. ضيف رقم موبايل أو إيميل العميل عشان تستخدمه.',
  COUPON_NOT_ELIGIBLE: 'الكوبون ده مش بينطبق على المنتجات دي.',
  COUPON_NOT_STARTED: 'الكوبون ده لسه ماابتداش.',
  COUPON_VALUE_REQUIRED: 'الكوبون ملوش قيمة خصم. ضيف القيمة.',
  // also sent for a used-up and an expired coupon (order.service.ts translateDoRefusal)
  INVALID_COUPON: 'الكوبون ده مش شغّال. راجع الكود أو استخدم كوبون تاني.',
  MISSING_CODE: 'اكتب كود الكوبون.',
  UNKNOWN_TARGET: { '"{}" is not in the 3D model': '«{0}» مش موجود في الموديل.' },
  INVALID_POSTER: 'صورة الغلاف لازم تكون من الصور المرفوعة في متجرك.',
  INVALID_BODY: RELOAD,
};

// ── stock, purchasing, shipping ─────────────────────────────────────────────────────────────────────────────────────
const STOCK: Record<string, RefusalArabic> = {
  INSUFFICIENT_STOCK: 'المخزون مينفعش ينزل عن صفر. قلّل الكمية.',
  VARIANT_PRODUCT: same(
    'المنتج ده مخزونه على المتغيرات. عدّل مخزون المتغير نفسه.',
    'This product tracks stock on its variants. Adjust the variant inventory instead.',
    'This product tracks stock on its variants. Set the warehouse stock per variant instead.'
  ),
  WAREHOUSE_LAST_ACTIVE: same(
    'ده المستودع الشغال الوحيد. اعمل مستودع تاني الأول.',
    'Cannot disable the only active warehouse. Create another first.',
    'Cannot deactivate the only active warehouse. Create another first.'
  ),
  NO_WAREHOUSES: 'مفيش مستودع شغال. ضيف مستودع أو فعّل واحد من «المستودعات».',
  // Row 437 gives this refusal its own Arabic; until then the step that works is a purchase order made by hand.
  SUPPLIER_REQUIRED:
    'الصنف ده لسه ملوش مورد. اعمل أمر الشراء بنفسك من «أوامر الشراء» واختار المورد.',
  PO_ITEM_NOT_FOUND: 'فيه سطر استلام مش في أمر الشراء ده. حدّث الصفحة.',
  RECEIVE_EXCEEDS_QTY: {
    'Cannot receive {}; that would exceed the ordered quantity ({}).':
      'مينفعش تستلم {0}: كده هتعدّي الكمية المطلوبة ({1}).',
  },
  VARIANT_PRODUCT_MISMATCH: 'فيه سطر في أمر الشراء متغيره مش تبع المنتج. اختار المتغير تاني.',
  INVALID_CARRIER: {
    'Unknown carrier: {}': 'شركة الشحن دي مش معروفة. اختار شركة من القائمة.',
    'Choose the carrier of this statement': 'اختار شركة الشحن بتاعة الكشف ده.',
  },
  CARRIER_CREDENTIALS_UNRESOLVED:
    'اكتب بيانات شركة الشحن من الأول: المحفوظة مقدرناش نقراها، ولو حفظت دلوقتي هتتمسح.',
  LABEL_NOT_SUPPORTED: 'شركة الشحن دي ملهاش بوليصة تتطبع.',
  NOT_MANUAL: 'التعديل باليد للشحنات اليدوية بس.',
  PICKUP_DATE_OUT_OF_RANGE: {
    'Pickup date must be between today and {} days ahead (Cairo time)':
      'اختار ميعاد استلام من النهارده. أقصى عدد أيام قدام: {0}',
  },
  PICKUP_WINDOW_REQUIRED: 'اختار ميعاد الاستلام: وقت بداية قبل وقت النهاية.',
  STATEMENT_TOO_LARGE: { 'At most {} lines per upload': 'أقصى عدد سطور في الملف الواحد: {0}' },
  INVALID_DELIVERY_FEE: 'سعر التوصيل مش صح. اكتب رقم صفر أو أكبر.',
  INVALID_ZONES: 'فيه مناطق شحن مش موجودة. حدّث الصفحة.',
};

// ── files and imports ───────────────────────────────────────────────────────────────────────────────────────────────
const FILES: Record<string, RefusalArabic> = {
  NO_FILE: same(
    'مفيش ملف اترفع. اختار الملف وارفعه تاني.',
    'No file uploaded. Send field name: file',
    'No file',
    'No file uploaded',
    'No font file uploaded'
  ),
  no_file: 'مفيش ملف اترفع. اختار الملف وارفعه تاني.',
  NO_FILES: same(
    'مفيش ملفات اترفعت. اختار الملفات وارفعها تاني.',
    'No files uploaded',
    'No files were uploaded.'
  ),
  EMPTY_FILE: 'الملف فاضي. اختار ملف تاني.',
  FILE_TOO_LARGE: {
    'A file is too large.': 'فيه ملف حجمه كبير. صغّره وارفعه تاني.',
    'The screenshot must be smaller than 8 MB': 'صورة الإيصال لازم تكون أصغر من 8 ميجا.',
    'File size exceeds maximum of {}MB': 'حجم الملف أكبر من {0} ميجا.',
    'Document must be between 1 byte and 10 MB': 'المستند لازم يكون مش فاضي وأقل من 10 ميجا.',
  },
  INVALID_FILE_TYPE: {
    'Unsupported file type: {}. Allowed: jpeg, png, webp':
      'نوع الملف ده مش مدعوم. ارفع JPG أو PNG أو WebP.',
    'Invalid file type: {}': 'نوع الملف ده مش مدعوم.',
    'Upload a JPG, PNG or WebP screenshot': 'ارفع صورة JPG أو PNG أو WebP.',
    'Upload the receipt screenshot (JPG, PNG or WebP)':
      'ارفع صورة الإيصال بصيغة JPG أو PNG أو WebP.',
    'File type not allowed. Allowed types: {}': 'نوع الملف ده مش مسموح. اختار ملف تاني.',
  },
  UNSUPPORTED_FILE_TYPE: {
    'Only photos (JPG, PNG, WebP, HEIC) and PDF files are supported.':
      'ارفع صور (JPG أو PNG أو WebP أو HEIC) أو ملفات PDF بس.',
    'Unreadable file.': 'مقدرناش نقرا الملف. جرّب ملف تاني.',
  },
  INVALID_FONT_TYPE: { 'Invalid font file: {} ({})': 'ملف الخط «{0}» مش مدعوم.' },
  INVALID_VIDEO_TYPE: 'ارفع فيديو MP4 أو WebM بس.',
  INVALID_VIDEO_CONTENT: 'الملف ده مش فيديو MP4 أو WebM سليم. جرّب ملف تاني.',
  VIDEO_TOO_LARGE: 'الفيديو أكبر من 6 ميجا. صغّره وارفعه تاني.',
  LIMIT_UNEXPECTED_FILE: 'ارفع ملف واحد بس.',
  LIMIT_FILE_COUNT: 'ارفع ملف واحد بس.',
  ICON_GENERATION_FAILED: 'الأيقونة لازم تكون صورة PNG مربعة.',
  MEDIA_URL_REQUIRED: {
    '{} must be an image uploaded through the media library':
      'ارفع الصورة من نفس الصفحة واحفظ تاني.',
  },
  TOO_MANY_FILES: { 'At most {} files per import.': 'أقصى عدد ملفات في الاستيراد الواحد: {0}' },
  NOTHING_TO_CREATE: 'وافق على منتج واحد على الأقل الأول.',
  EMPTY_XLSX: 'الملف مفيهوش أي صفحات.',
  INVALID_XLSX: 'مقدرناش نقرا ملف الإكسيل. احفظه XLSX وارفعه تاني.',
  NO_HEADER: 'مش لاقيين صف العناوين في الملف. حط العناوين في أول صف.',
  NO_ROWS: 'الملف فيه العناوين بس. ضيف البيانات تحتها.',
  INVALID_CSV: {
    'CSV file must have a header row and at least one data row':
      'ملف CSV لازم يكون فيه صف عناوين وصف بيانات على الأقل.',
    'CSV file is empty': 'ملف CSV فاضي.',
    'Shopify CSV is missing the "Variant Price" column': 'ملف Shopify ناقصه عمود «Variant Price».',
  },
  INVALID_DATA: {
    ...same(
      RELOAD,
      'id is required for category SEO',
      'id is required for product SEO',
      'csvData or xlsxBase64 is required',
      'csvData is required and must be a string',
      'xlsxBase64 is required and must be a base64 string'
    ),
    'xlsx file must be between 1 byte and {} bytes':
      'ملف الإكسيل فاضي أو حجمه كبير. قسّمه على ملفات أصغر وارفعه تاني.',
  },
  EXPORT_TOO_LARGE: {
    'Your store has more than {} rows, which is above what a single export can carry. Export the orders, products and customers from their own pages, or contact Ebda Store support for a full export.':
      'بيانات متجرك أكبر من إنها تنزل في ملف واحد. صدّر الطلبات والمنتجات والعملاء كل واحد من صفحته، أو كلّم دعم «ابدأ ستور».',
  },
  INVALID_FOLDER: same(
    RELOAD,
    'Video uploads are limited to: {}',
    "Folder '{}' is not allowed. Allowed: {}"
  ),
  INVALID_KEY: RELOAD,
  INVALID_DERIVED_KEY: RELOAD,
  INVALID_VARIANT_KEY: RELOAD,
  INVALID_PREFIX: same(
    RELOAD,
    'deleteByPrefix requires a scoped prefix',
    'listByPrefix requires a store-scoped prefix',
    'listStoreSizes requires a store id'
  ),
  BAD_PRIVATE_KEY: RELOAD,
};

// ── store setup, domain, design, pages ──────────────────────────────────────────────────────────────────────────────
const STORE: Record<string, RefusalArabic> = {
  AUTO_GUIDE_ITEM: 'الخطوة دي بتكمل لوحدها من بيانات متجرك.',
  INVALID_GUIDE_ITEM: RELOAD,
  CONFIRM_REQUIRED: 'اقرا الشرح وأكّد الأول عشان تكمّل.',
  CONFIRM_TOKEN_INVALID: 'التأكيد انتهت مدته. راجع وأكّد تاني.',
  SLUG_MISMATCH: 'عنوان المتجر اللي كتبته مش مطابق. اكتبه زي ما هو.',
  SLUG_TAKEN: {
    ...same(
      'العنوان ده واخده متجر تاني. اختار عنوان تاني.',
      'This store address is already taken',
      'Store URL is already taken'
    ),
    'A blog post with that slug already exists': 'فيه مقالة بنفس الرابط. غيّر رابط المقالة.',
  },
  SLUG_RESERVED: 'العنوان ده محجوز. اختار عنوان تاني.',
  SLUG_PROTECTED: 'العنوان ده اسم محمي. اختار عنوان تاني.',
  SLUG_NOT_PROTECTED: 'العنوان ده مش محمي. استخدمه على طول.',
  SLUG_TOO_SHORT: 'العنوان قصير. اكتب حروف أكتر.',
  SLUG_TOO_LONG: 'العنوان طويل. قصّره.',
  SLUG_INVALID_CHARS: 'العنوان فيه حروف مش مسموحة. استخدم حروف إنجليزي صغيرة وأرقام وشرطة (-).',
  SLUG_INVALID_HYPHEN: 'العنوان مينفعش يبدأ أو يخلص بشرطة، ولا يكون فيه شرطتين ورا بعض.',
  INVALID_SLUG: {
    'Slug must be lowercase letters, numbers, and dashes (1-80 chars)':
      'الرابط لازم يكون حروف إنجليزي صغيرة وأرقام وشرطة، لحد 80 حرف.',
    'Slug must be 1-64 chars: lowercase letters, Arabic letters, digits, dashes (cannot start/end with dash)':
      'الرابط لازم يكون حروف عربي أو إنجليزي صغيرة وأرقام وشرطة، لحد 64 حرف، ومن غير شرطة في الأول أو الآخر.',
  },
  DOMAIN_TAKEN: same(
    'الدومين ده مستخدم في متجر تاني. اختار دومين تاني.',
    'Domain is already in use by another store',
    'Domain is already in use'
  ),
  INVALID_LOOK: 'الشكل ده مش موجود. اختار شكل من القائمة.',
  LOOK_NOT_AVAILABLE: same(
    'الشكل ده مش متاح. اختار شكل تاني.',
    'This look is not available for new stores',
    'This look is not available yet'
  ),
  TEMPLATE_NOT_AVAILABLE: 'القالب ده مش متاح للمتاجر الجديدة. اختار قالب تاني.',
  TEMPLATE_RETIRED: 'القالب ده اتوقف. اختار شكل من الموجودين.',
  INVALID_TEMPLATE: 'اختار شكل للمتجر بدل القالب ده.',
  MISSING_TEMPLATE: 'اختار قالب.',
  NO_LOGO: 'ارفع شعار المتجر الأول.',
  PAGE_DISABLED: 'الصفحة دي مقفولة من إعدادات المتجر.',
  PAGE_SETTINGS_MOVED: {
    'These settings are edited per page in the visual editor: {}':
      'الإعدادات دي بقت بتتعدّل لكل صفحة من «المحرر».',
  },
  PAGE_SLUG_RESERVED: 'دي صفحة أساسية في المتجر. عدّلها بدل ما تعملها من جديد.',
  STORE_STORAGE_REMOVED: 'المتجر ده مبقاش متاح.',
  NOT_A_DO_STORE: 'الخطوة دي مش متاحة للمتجر ده.',
  STORE_NOT_RESOLVED: RELOAD,
  STORE_REQUIRED: RELOAD,
  MISSING_STORE: same(RELOAD, 'Store ID is required', 'storeId is required for font uploads'),
  MISSING_STORE_ID: RELOAD,
  MISSING_TENANT: same(
    RELOAD,
    'storeId is required',
    'A private object must be store-scoped',
    "Refusing to write an un-namespaced R2 key for folder '{}': every upload must be scoped to a storeId so it can be attributed and reclaimed on tenant delete."
  ),
  PRODUCT_ID_REQUIRED: RELOAD,
  INVALID_CURSOR: RELOAD,
  INVALID_JSON: RELOAD,
  BAD_FIELD: RELOAD,
  UNDO_SCOPE_REQUIRED: 'حدد عايز ترجّع إيه: تغيير واحد أو عملية كاملة أو منتج.',
};

// ── accounts, customers, loyalty, team, billing, accounting ─────────────────────────────────────────────────────────
const ACCOUNTS: Record<string, RefusalArabic> = {
  ALREADY_EXISTS: {
    'Customer already has loyalty points': 'العميل ده ليه نقاط ولاء بالفعل.',
    'Store with this domain already exists': 'الدومين ده مستخدم في متجر تاني. اختار دومين تاني.',
    'Provider already configured for this store': 'وسيلة الدفع دي متضافة للمتجر بالفعل.',
    'You have already reviewed this product for this order':
      'العميل قيّم المنتج ده في الطلب ده قبل كده.',
  },
  // duplicates: each says what clashes, and quotes the code where the API sends it
  DUPLICATE_CODE: {
    'A coupon with the code "{}" already exists': 'فيه كوبون بالكود «{0}» بالفعل. اختار كود تاني.',
  },
  COUPON_CODE_TAKEN: {
    'A coupon with the code {} already exists. Rename it, then try again.':
      'فيه كوبون بالكود «{0}» بالفعل. غيّر الاسم وجرّب تاني.',
  },
  WAREHOUSE_CODE_EXISTS: {
    'A warehouse with code "{}" already exists': 'فيه مستودع بالكود «{0}» بالفعل. اختار كود تاني.',
  },
  ACCOUNT_CODE_EXISTS: {
    'Account code {} already exists in this store':
      'كود الحساب «{0}» موجود بالفعل. اختار كود تاني.',
  },
  PAGE_EXISTS: 'فيه صفحة بنفس الرابط، ومفيش حاجة اتحفظت. غيّر الرابط.',
  DUPLICATE_REFERENCE: 'رقم التحويل ده اتستخدم قبل كده. كل تحويل بيدفع مرة واحدة بس.',
  PAYMENT_TAKEN: 'جزء من الطلب ده اتدفع قبل كده. استخدم التوصيل اليدوي.',
  TAG_EXISTS: 'فيه وسم بنفس الاسم. اكتب اسم تاني.',
  DUPLICATE_NAME: 'فيه مجموعة بنفس الاسم. اكتب اسم تاني.',
  DUPLICATE_EMAIL: 'فيه مسوّق بنفس الإيميل. اكتب إيميل تاني.',
  EMAIL_TAKEN: 'فيه حساب بنفس الإيميل ده. اكتب إيميل تاني.',
  REORDER_RULE_EXISTS: 'الصنف ده ليه قاعدة إعادة طلب بالفعل. عدّل القاعدة الموجودة.',
  LOYALTY_DISABLED: same(
    // two checks send this: the merchant's switch on the loyalty screen, and the feature itself
    'برنامج الولاء مش شغّال للمتجر ده. اتأكد إنه مفعّل من «الولاء» وإن باقتك فيها الميزة.',
    'Loyalty program is not enabled for this store',
    'Loyalty program is not enabled'
  ),
  INSUFFICIENT_POINTS: 'نقاط العميل مش كفاية.',
  NO_POINTS: 'العميل ده معندوش نقاط.',
  MIN_POINTS_NOT_MET: { 'Minimum {} points required to redeem': 'أقل عدد نقاط للاستبدال {0}.' },
  DEFAULT_GROUP_REQUIRED: 'اختار مجموعة تانية تبقى الافتراضية بدل ما تشيل دي.',
  IDENTITY_REQUIRED: 'اختار عميل مسجل، أو اكتب رقم موبايل أو إيميل.',
  PAGE_LIMIT_EXCEEDED: {
    'Staff can browse the first {} customers; search to find a specific one':
      'الموظف يقدر يتصفح أول {0} عميل. دوّر بالاسم أو الرقم على عميل معين.',
  },
  INSUFFICIENT_BALANCE: 'المبلغ أكبر من الرصيد المستحق. قلّله وجرّب تاني.',
  MISSING_REF: 'كود الإحالة ناقص.',
  INVALID_WALLET_AMOUNT: {
    'Amount must be a non-zero whole number of piastres': 'اكتب مبلغ صحيح غير الصفر.',
    'Amount exceeds the maximum single movement': 'المبلغ أكبر من أقصى حركة واحدة. قلّله.',
  },
  INVALID_AMOUNT: same(
    'المبلغ لازم يكون أكبر من صفر.',
    'Payout amount must be greater than zero',
    'The amount must be a positive number of piastres'
  ),
  INVALID_STATUS: {
    'Invalid status': 'الحالة دي مش صح. اختار حالة من القائمة.',
    'Status must be active or suspended': 'الحالة لازم تكون معتمد أو معلّق.',
    'Only pending affiliates can be approved': 'الاعتماد للمسوقين اللي لسه مستنيين بس.',
    'Only pending affiliates can be rejected': 'الرفض للمسوقين اللي لسه مستنيين بس.',
    'Only an admin-granted plan can have status comped': 'الحالة دي للباقة اللي الإدارة منحتها بس.',
    'Return must be received before completing': 'سجّل استلام المرتجع الأول وبعدين اقفله.',
  },
  SIGNUP_FORM_INVALID: 'الصفحة دي انتهت مدتها. حدّث الصفحة وجرّب تاني.',
  SIGNUP_TOO_FAST: 'استنى شوية وابعت تاني.',
  TURNSTILE_FAILED: 'أكّد إنك مش روبوت وابعت تاني.',
  EMAIL_DOMAIN_NOT_ALLOWED: 'استخدم إيميل دائم، مش إيميل مؤقت.',
  INVALID_PASSWORD: 'كلمة السر الحالية غلط.',
  TOKEN_EXPIRED: 'رابط التأكيد انتهت مدته. اطلب رابط جديد.',
  TOKEN_INVALID: same(
    'الرابط ده مش صح أو انتهت مدته. اطلب رابط جديد.',
    'Invalid or expired reset token',
    'Invalid verification token'
  ),
  INVITE_INVALID: same(
    'رابط الدعوة مش صح أو انتهت مدته. اطلب دعوة جديدة.',
    'This invitation link is invalid or has expired.',
    'This invitation link is invalid, used or revoked.'
  ),
  MFA_BAD_CODE: same(
    'الكود غلط. اكتب الكود الجديد من تطبيق المصادقة.',
    'Invalid code',
    'Invalid code — MFA disable rejected'
  ),
  MFA_NOT_ENABLED: 'التحقق بخطوتين مش مفعّل على الحساب ده.',
  MFA_NOT_STARTED: 'ابدأ خطوات التفعيل من الأول.',
  MFA_REAUTH_REQUIRED: 'اكتب كود التحقق الحالي عشان تفعّله من جديد.',
  PASSKEY_REGISTRATION_FAILED: 'مقدرناش نسجل مفتاح المرور. جرّب تاني.',
  NOT_IMPERSONATING: RELOAD,
  USE_ME_ERASE: RELOAD,
  PG_ACCOUNTS_REMOVED: RELOAD,
  CANNOT_DELETE_SELF: 'مينفعش تمسح حسابك إنت.',
  LAST_SUPER_ADMIN: 'ده آخر مدير للمنصة، مينفعش يتمسح.',
  USER_DELETED: 'المستخدم ده ممسوح.',
  INVALID_STORE_LIMIT: {
    "Give the owner's store limit: a whole number from {} to {}":
      'اكتب حد المتاجر: رقم صحيح من {0} لـ {1}.',
  },
  LIMIT_NOT_APPLICABLE: 'الحد بيتكتب مع طلبات زيادة عدد المتاجر بس.',
  INVALID_FEATURE_KEY: { 'Unknown feature key: {}': RELOAD },
  INVALID_ENGINE: same(RELOAD, 'Unsupported answer-engine provider: {}'),
  INVALID_INPUT: {
    'userId must be a valid UUID': RELOAD,
    'The delivery question is not valid': 'إجابة سؤال التوصيل مش صح. اختار تاني.',
  },
  INVALID_PHONE: 'رقم الموبايل مش صح. راجعه وجرّب تاني.',
  NOTIFICATION_CREDENTIALS_UNRESOLVED:
    'اكتب بيانات الإشعارات من الأول: المحفوظة مقدرناش نقراها، ولو حفظت دلوقتي هتتمسح.',
  ETA_SECRET_REQUIRED: 'اكتب الـ Client ID والـ Client Secret.',
  NO_PAYMENT_METHOD: {
    'Keep at least one payment method enabled so customers can check out':
      'سيب طريقة دفع واحدة على الأقل مفعّلة عشان العملاء يقدروا يطلبوا.',
    'Enable a payment method before going live': 'فعّل طريقة دفع الأول وبعدين انشر المتجر.',
  },
  GLOBAL_PAYMENT_CONFIG_UNSUPPORTED: 'الدفع بيتظبط لكل متجر لوحده. افتح «إعدادات الدفع» في المتجر.',
  REASON_REQUIRED: {
    'This store is suspended: write why you are refunding on its behalf':
      'المتجر موقوف. اكتب سبب الاسترداد بالنيابة عنه.',
    'Write why the payment is rejected': 'اكتب سبب رفض الدفعة.',
    'Write why': 'اكتب السبب.',
    'Write why (5+ characters)': 'اكتب السبب (5 حروف على الأقل).',
    'Write why the receipt is rejected': 'اكتب سبب رفض الإيصال.',
  },
  RECIPIENT_REQUIRED: 'اكتب الاسم اللي ظاهر في إيصال الاسترداد.',
  INVALID_OVERRIDE_REASON: 'اكتب سبب قصير (من 3 لـ 300 حرف).',
  INVALID_REFERENCE: {
    'A referenced record does not exist': 'فيه حاجة مربوطة بالطلب ده مبقتش موجودة. حدّث الصفحة.',
    'Enter the payment reference': 'اكتب رقم عملية الدفع.',
    'The refund reference is 8 to 20 digits': 'رقم عملية الاسترداد من 8 لـ 20 رقم.',
    'The transfer reference is 8 to 20 digits': 'رقم عملية التحويل من 8 لـ 20 رقم.',
  },
  INVALID_DATE: same('التاريخ مش صح. راجعه.', 'Invalid date', 'The refund date is not valid'),
  INVALID_PERIOD: {
    'Give both the period start and end, or neither':
      'اكتب بداية الفترة ونهايتها الاتنين، أو سيبهم فاضيين.',
    'The period must end after it starts': 'نهاية الفترة لازم تكون بعد بدايتها.',
    'The period is too long for a manual payment': 'الفترة طويلة على الدفع اليدوي. قصّرها.',
  },
  INVALID_MODE: RELOAD,
  PLAN_CODE_REQUIRED: 'اختار باقة.',
  PLAN_NOT_PURCHASABLE: 'الباقة دي مش متاحة للشراء. اختار باقة تانية.',
  PLAN_PRICE_INVALID: 'سعر الباقة مش صح. كلّم دعم «ابدأ ستور».',
  PLAN_PRICE_NOT_SET: {
    'The {} price for this plan has not been set yet':
      'سعر الباقة للمدة دي لسه ماتحددش. اختار مدة تانية.',
  },
  PLAN_VIA_SUBSCRIPTION: 'غيّر الباقة من اشتراك المتجر.',
  SAME_PLAN: 'إنت على الباقة دي بالفعل.',
  INVALID_PAID_FROM: {
    'Paid-from account not found for this store.': 'الحساب المدفوع منه مش موجود. اختار حساب تاني.',
    'Paid-from account must be a cash or bank account (codes 1000–1099).':
      'اختار حساب خزنة أو بنك (الأكواد من 1000 لـ 1099).',
  },
  bad_request: same(
    'فيه بيانات مش صح. راجع اللي كتبته وجرّب تاني.',
    'journalEntryId required for match action',
    '{}' // the finance routes pass their own English through under this code
  ),
};

// pq-allow(unused-export): test seam, imported by tests/unit/admin-refusal-arabic.test.ts
export const REFUSAL_AR: Readonly<Record<string, RefusalArabic>> = {
  ...ORDERS,
  ...RETURNS,
  ...CATALOG,
  ...STOCK,
  ...FILES,
  ...STORE,
  ...ACCOUNTS,
};

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The Arabic for a refusal, or null when this file has none for it. */
export function refusalArabic(code: string, serverMessage: string): string | null {
  const entry = Object.prototype.hasOwnProperty.call(REFUSAL_AR, code) ? REFUSAL_AR[code] : null;
  if (!entry) return null;
  const arabicMessage = /[\u0600-\u06FF]/.test(serverMessage);
  // a message the server already wrote in Arabic beats a sentence that does not quote it
  if (typeof entry === 'string') return arabicMessage ? null : entry;
  for (const [english, arabic] of Object.entries(entry)) {
    // a bare `{}` would swallow the server's own Arabic
    if (english === '{}' && arabicMessage) continue;
    const pattern = english.split('{}').map(escape).join('(.+?)');
    const match = new RegExp(`^${pattern}$`, 's').exec(serverMessage);
    if (match) return arabic.replace(/\{(\d)\}/g, (_m, i) => match[Number(i) + 1] ?? '');
  }
  return null;
}
