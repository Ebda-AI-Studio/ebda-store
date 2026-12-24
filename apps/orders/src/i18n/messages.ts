/**
 * Lightweight client-side i18n for the Orders PWA. The full admin uses
 * next-intl with server-side locale negotiation; this PWA is fully
 * client-rendered (offline-installable) so a flat client dictionary + a
 * localStorage-persisted locale is the right fit — no server round-trip,
 * works offline.
 */
import { BRAND } from '@ebda/shared';

export type Locale = 'en' | 'ar';

export interface Messages {
  appName: string;
  login: {
    title: string;
    subtitle: string;
    email: string;
    password: string;
    submit: string;
    submitting: string;
    invalidEmail: string;
    passwordRequired: string;
    failed: string;
    invalidCredentials: string;
    emailNotVerified: string;
    tooManyAttempts: string;
    invalidCode: string;
    serverError: string;
    signInBusy: string;
    passkeyRequired: string;
    passkeySignIn: string;
    passkeyOr: string;
    signOutPending: string;
    signInAgain: string;
    adminOnly: string;
    rememberMe: string;
    mfaTitle: string;
    mfaSubtitle: string;
    mfaCodeLabel: string;
    mfaVerify: string;
    mfaCodeRequired: string;
    back: string;
  };
  store: {
    pick: string;
    all: string;
    none: string;
  };
  orders: {
    title: string;
    empty: string;
    emptyFiltered: string;
    loading: string;
    retry: string;
    error: string;
    mfaRequired: string;
    mfaAction: string;
    refresh: string;
    items: string;
    oneItem: string;
    newOrderToast: string;
  };
  dateRange: {
    today: string;
    last7: string;
    last30: string;
    custom: string;
    from: string;
    to: string;
    apply: string;
  };
  search: {
    placeholder: string;
    clear: string;
    count: string;
  };
  bulk: {
    selected: string;
    selectAll: string;
    markPaid: string;
    markPaidConfirm: string;
    processing: string;
    clearSelection: string;
    markPaidSuccess: string;
    markPaidError: string;
    readOnly: string;
  };
  missingReceipts: {
    title: string;
    body: string;
    outOfReach: string;
    show: string;
    hide: string;
    retry: string;
    retrying: string;
    paidOn: string;
    tooOld: string;
    newestOnly: string;
    issued: string;
    stillMissing: string;
    stillMissingNote: string;
    retryFailed: string;
    loadFailed: string;
  };
  perPage: {
    label: string;
  };
  filters: Record<string, string>;
  status: Record<string, string>;
  /** The word for a status this app has no words for (a future status): never blank, never the stored code. */
  statusOther: string;
  /** Verb label for the button that moves an order to this status (a status name reads as a state). */
  action: Record<string, string>;
  /** InstaPay: the merchant confirms a manual transfer arrived (one-thumb flow). */
  instapay: {
    confirm: string;
    sheetTitle: string;
    sheetBody: string;
    sheetYes: string;
    sheetNo: string;
    confirmed: string;
    alreadyConfirmed: string;
    failed: string;
    expired: string;
    reference: string;
    waiting: string;
  };
  detail: {
    back: string;
    customer: string;
    phone: string;
    email: string;
    address: string;
    items: string;
    summary: string;
    subtotal: string;
    tax: string;
    shipping: string;
    deliveryFee: string;
    codFee: string;
    taxIncluded: string;
    discount: string;
    coupon: string;
    promotion: string;
    /** Loyalty-points redemption portion of the discount (issue 197). */
    loyaltyPoints: string;
    total: string;
    /** Customer wallet (D1) — store credit applied to this order. */
    paidFromWallet: string;
    /** Customer wallet (D1) — what the gateway / courier collects. */
    amountDue: string;
    notes: string;
    customerNotes: string;
    payment: string;
    paymentStatus: string;
    paymentMethod: string;
    paymentTransactionId: string;
    paymentLink: string;
    paid: string;
    unpaid: string;
    remain: string;
    refunded: string;
    disputed: string;
    refundedAmount: string;
    partially_refunded: string;
    delivery: string;
    deliverTo: string;
    deliverBy: string;
    deliverAt: string;
    selfShipping: string;
    callCustomer: string;
    whatsappCustomer: string;
    itemCount: string;
    viewAll: string;
    showLess: string;
    bundleBadge: string;
    notFound: string;
    updateStatus: string;
    markPaid: string;
    updating: string;
    statusUpdated: string;
    paidMarked: string;
    readOnly: string;
    qty: string;
    personalisation: string;
    copy: string;
    copied: string;
    timeline: string;
    timelineEmpty: string;
    timelineLoadFailed: string;
    timelineBy: string;
    openInvoice: string;
    emailInvoice: string;
    address_block: string;
    address_street: string;
    address_avenue: string;
    address_house: string;
    address_building: string;
    address_floor: string;
    address_apt: string;
    documents: {
      title: string;
      empty: string;
      loadFailed: string;
      issued: string;
      cancelled: string;
      types: Record<string, string>;
    };
    cancelDialog: {
      object: string;
      consequence: string;
      confirmLabel: string;
      keepLabel: string;
    };
    actions: {
      processed: string;
      cancel: string;
      markPaid: string;
      howPaid: string;
      howPaidDescription: string;
      back: string;
      paidCash: string;
      paidInstapay: string;
      paidBankTransfer: string;
      paymentLink: string;
      paymentLinkExisting: string;
      issueNewLink: string;
      copyLink: string;
      linkCopied: string;
      clipboardError: string;
      issueModalTitle: string;
      issueModalDesc: string;
      copyLinkDesc: string;
      issuing: string;
      linkGenerated: string;
      paymentUrl: string;
      done: string;
      issueLinkFailed: string;
      linkNotConfirmed: string;
      linkInProgress: string;
      sameLink: string;
      refreshPayment: string;
      refreshChecking: string;
      refreshFailed: string;
      paymentUpdatedTo: string;
      providerStatusNoChange: string;
      refundViaProvider: string;
      refundChecking: string;
      refundModalTitle: string;
      refundModalDesc: string;
      refundModalEffects: string;
      refundReasonLabel: string;
      refundReasonPlaceholder: string;
      refundNow: string;
      refunding: string;
      refundRequested: string;
      refundFailed: string;
      refreshRefund: string;
      refreshRefundChecking: string;
      refreshRefundFailed: string;
      refundStatusCompleted: string;
      refundStatusFailed: string;
      refundStatusPending: string;
      refundStatusNoChange: string;
      emailInvoiceSent: string;
      emailInvoiceNoEmail: string;
      emailInvoiceFailed: string;
      invoiceOpenFailed: string;
      manualRefundTitle: string;
      manualRefundDesc: string;
      manualRefundConfirm: string;
      manualRefundMethodLabel: string;
      manualRefundMethods: Record<string, string>;
      manualRefundReferenceLabel: string;
      manualRefundReferencePlaceholder: string;
      manualRefundFailed: string;
      amountLabel: string;
      amountUpTo: string;
      amountInvalid: string;
      amountLoweredCard: string;
      amountLoweredHand: string;
      amountConfirm: string;
      amountAboveCap: string;
      amountUnconfirmed: string;
      amountDefaultReason: string;
      amountSent: string;
      amountAlready: string;
    };
  };
  connection: {
    line: string;
    opensByItself: string;
    tryNow: string;
    trying: string;
    signInAgain: string;
  };
  nav: {
    orders: string;
    logout: string;
  };
  install: {
    cta: string;
    dismiss: string;
  };
  notifications: {
    title: string;
    body: string;
    enable: string;
    enabling: string;
    dismiss: string;
    enabled: string;
    denied: string;
    failed: string;
    swNotReady: string;
    serverError: string;
    iosHint: string;
    off: string;
    offReopen: string;
  };
  notFound: {
    line: string;
    hint: string;
    searchOrders: string;
    orders: string;
    home: string;
    backToSite: string;
  };
}

export const MESSAGES: Record<Locale, Messages> = {
  en: {
    appName: `${BRAND.product.nameEn} Orders`,
    login: {
      title: `${BRAND.product.nameEn} Orders`,
      subtitle: 'Sign in to manage your orders.',
      email: 'Email',
      password: 'Password',
      submit: 'Sign in',
      submitting: 'Signing in…',
      invalidEmail: 'Enter a valid email address.',
      passwordRequired: 'Password is required.',
      failed: 'We could not sign you in. Try again.',
      invalidCredentials: 'The email or password is not right. Check them and try again.',
      emailNotVerified: 'Verify your email first. We sent you a code.',
      tooManyAttempts: 'Too many attempts. Wait a few minutes and try again.',
      invalidCode: 'That code is wrong or has expired. Try again.',
      serverError: 'Something went wrong on our side. Try again in a moment.',
      signInBusy:
        'Another open page of your store is still busy signing in. Wait a few seconds and try again.',
      passkeyRequired:
        'This account has a passkey, so the password alone does not sign in. Use “Sign in with a passkey”.',
      passkeySignIn: 'Sign in with a passkey',
      passkeyOr: 'or',
      signOutPending:
        'The last sign-out has not gone through yet. Check your connection and try again.',
      signInAgain: 'Please sign in again to continue.',
      adminOnly: 'This app is for store staff. Customer accounts cannot sign in here.',
      rememberMe: 'Remember me',
      mfaTitle: 'Two-factor authentication',
      mfaSubtitle: 'Enter the 6-digit code from your authenticator app (or a backup code).',
      mfaCodeLabel: 'Authentication code',
      mfaVerify: 'Verify',
      mfaCodeRequired: 'Enter your authentication code.',
      back: 'Back',
    },
    store: {
      pick: 'Store',
      all: 'All stores',
      none: 'No stores available.',
    },
    orders: {
      title: 'Orders',
      empty: 'No orders yet.',
      emptyFiltered: 'No orders match this filter.',
      loading: 'Loading orders…',
      retry: 'Retry',
      error: 'Could not load orders.',
      mfaRequired:
        'Set up two-factor sign-in (an authenticator app or a passkey) to work on this store.',
      mfaAction: 'Set up now',
      refresh: 'Refresh',
      items: 'items',
      oneItem: '1 item',
      newOrderToast: 'New order received',
    },
    dateRange: {
      today: 'Today',
      last7: 'Last 7 days',
      last30: 'Last 30 days',
      custom: 'Custom',
      from: 'From',
      to: 'To',
      apply: 'Apply',
    },
    search: {
      placeholder: 'Search by order # or customer…',
      clear: 'Clear search',
      count: 'Orders: {count}',
    },
    bulk: {
      selected: '{count} selected',
      selectAll: 'Select all unpaid cash orders ({count})',
      markPaid: 'Mark paid',
      markPaidConfirm: 'Mark {count} order(s) as paid?',
      processing: 'Processing…',
      clearSelection: 'Clear',
      markPaidSuccess: '{count} order(s) marked as paid',
      markPaidError: 'Could not mark orders as paid',
      readOnly: 'You need manage permission to bulk-mark orders.',
    },
    missingReceipts: {
      title: 'Paid orders without a receipt: {count}',
      body: 'The money is recorded, but the receipt could not be issued. Ebda Store tries again every hour, or you can try now.',
      outOfReach:
        'Paid more than {days} days ago: {count}. A retry cannot issue these receipts. The orders stay paid. If you need a receipt, open the store admin and send the order number to the Ebda Store team.',
      show: 'Show orders',
      hide: 'Hide orders',
      retry: 'Try again now',
      retrying: 'Trying…',
      paidOn: 'Paid {date}',
      tooOld: 'Too old for a retry',
      newestOnly: 'Showing the newest {shown} of {total}.',
      issued: 'Receipts issued: {count}',
      stillMissing: 'Receipts still not issued: {count}.',
      stillMissingNote: 'The orders stay paid. Ebda Store tries again every hour.',
      retryFailed: 'The retry did not go through. Check your connection and try again.',
      loadFailed: 'Could not check for paid orders without a receipt.',
    },
    perPage: {
      label: 'per page',
    },
    filters: {
      all: 'All',
      new: 'New',
      awaiting: 'Awaiting InstaPay',
      paid: 'Paid',
      processing: 'Processing',
      shipped: 'Shipped',
      delivered: 'Delivered',
    },
    action: {
      pending: 'Move back to pending',
      awaiting_payment_confirmation: 'Wait for payment confirmation',
      confirmed: 'Confirm order',
      processing: 'Start processing',
      shipped: 'Mark as shipped',
      delivered: 'Mark as delivered',
      cancelled: 'Cancel order',
      refunded: 'Mark as refunded',
    },
    status: {
      pending: 'New',
      awaiting_payment_confirmation: 'Awaiting InstaPay',
      confirmed: 'Confirmed',
      processing: 'Processing',
      shipped: 'Shipped',
      delivered: 'Delivered',
      cancelled: 'Cancelled',
      refunded: 'Refunded',
      disputed: 'Disputed',
    },
    statusOther: 'Other status',
    instapay: {
      confirm: 'Confirm the money arrived',
      sheetTitle: 'Did the transfer arrive?',
      sheetBody:
        'Confirm only if you can see {amount} in your InstaPay account. The order then becomes confirmed and can ship.',
      sheetYes: 'Yes, payment received',
      sheetNo: 'Not yet',
      confirmed: 'Payment confirmed',
      alreadyConfirmed: 'Already confirmed',
      failed: 'Could not confirm the payment',
      expired: 'The confirmation window has expired',
      reference: 'Customer reference',
      waiting: 'Waiting for the transfer',
    },
    detail: {
      back: 'Back',
      customer: 'Customer',
      phone: 'Phone',
      email: 'Email',
      address: 'Delivery address',
      items: 'Items',
      summary: 'Summary',
      subtotal: 'Subtotal',
      tax: 'Tax',
      shipping: 'Shipping',
      deliveryFee: 'Delivery fee',
      codFee: 'Cash on delivery fee',
      taxIncluded: 'Incl. VAT',
      discount: 'Discount',
      coupon: 'Coupon',
      promotion: 'Promotion',
      loyaltyPoints: 'Loyalty points',
      total: 'Total',
      paidFromWallet: 'Paid from wallet',
      amountDue: 'Amount due',
      notes: 'Internal notes',
      customerNotes: 'Customer notes',
      payment: 'Payment',
      paymentStatus: 'Payment status',
      paymentMethod: 'Payment method',
      paymentTransactionId: 'Transaction ID',
      paymentLink: 'Payment link',
      paid: 'Paid',
      unpaid: 'Unpaid',
      remain: 'Remaining: {amount}',
      refunded: 'Refunded',
      disputed: 'Disputed',
      refundedAmount: 'Refunded {amount}',
      partially_refunded: 'Partially refunded',
      delivery: 'Delivery',
      deliverTo: 'Deliver to',
      deliverBy: 'Delivered by',
      deliverAt: 'Delivery date',
      selfShipping: 'Self shipping',
      callCustomer: 'Call',
      whatsappCustomer: 'WhatsApp',
      itemCount: '{count} items',
      viewAll: 'View all',
      showLess: 'Show less',
      bundleBadge: 'Bundle',
      notFound: 'Order not found.',
      updateStatus: 'Update status',
      markPaid: 'Mark as paid',
      updating: 'Updating…',
      statusUpdated: 'Status updated',
      paidMarked: 'Order marked as paid',
      readOnly: 'You have read-only access to orders.',
      qty: 'Qty',
      personalisation: 'Personalisation',
      copy: 'Copy',
      copied: 'Copied',
      timeline: 'Order timeline',
      timelineEmpty: 'No timeline events yet.',
      timelineLoadFailed: 'Could not load the order timeline. Close and open it to try again.',
      timelineBy: 'by {name}',
      openInvoice: 'View invoice',
      emailInvoice: 'Email invoice',
      address_block: 'Block',
      address_street: 'Street',
      address_avenue: 'Avenue',
      address_house: 'House',
      address_building: 'Building',
      address_floor: 'Floor',
      address_apt: 'Apt',
      documents: {
        title: 'Documents',
        empty: 'No documents have been issued for this order yet.',
        loadFailed: 'Could not load this order’s documents.',
        issued: 'Issued',
        cancelled: 'Cancelled',
        types: {
          tax_invoice: 'Tax invoice',
          receipt: 'Sales receipt',
          credit_note: 'Credit note',
          refund_receipt: 'Refund receipt',
          order_record: 'Archived order record',
          billing_record: 'Archived subscription billing record',
        },
      },
      cancelDialog: {
        object: 'Order {number}',
        consequence: 'The order is cancelled and its status cannot be restored.',
        confirmLabel: 'Cancel the order',
        keepLabel: 'Keep the order',
      },
      actions: {
        processed: 'Mark processed',
        cancel: 'Cancel',
        markPaid: 'Mark as paid',
        howPaid: 'How did the money come in?',
        howPaidDescription: 'We will record this order as paid. This action cannot be undone.',
        back: 'Back',
        paidCash: 'Cash',
        paidInstapay: 'InstaPay',
        paidBankTransfer: 'Bank transfer',
        paymentLink: 'Payment link',
        paymentLinkExisting: 'Payment link',
        issueNewLink: 'Issue a new link',
        copyLink: 'Copy link',
        linkCopied: 'Link copied to clipboard',
        clipboardError: 'Could not access clipboard — copy the link manually',
        issueModalTitle: 'Issue payment link',
        issueModalDesc: 'Order {order} — generate a payment link to collect payment.',
        copyLinkDesc: 'Generate the URL — copy and share via WhatsApp, email, or any channel.',
        issuing: 'Issuing payment link…',
        linkGenerated: 'Payment link generated',
        paymentUrl: 'Payment URL',
        done: 'Done',
        issueLinkFailed: 'Failed to issue payment link',
        linkNotConfirmed:
          "The customer's earlier payment is not confirmed yet, so no new link was made. Try again in a few minutes. If the customer says they paid, check your payment provider's dashboard first.",
        sameLink: 'This is the link you already have. No new one was made.',
        linkInProgress: 'This order is being processed. Wait a moment and try again.',
        refreshPayment: 'Refresh payment',
        refreshChecking: 'Checking…',
        refreshFailed: 'Refresh failed',
        paymentUpdatedTo: 'Payment status updated',
        providerStatusNoChange: 'The payment status has not changed',
        refundViaProvider: 'Refund via provider',
        refundChecking: 'Refunding…',
        refundModalTitle: 'Refund order {order}?',
        refundModalDesc:
          'A refund of {amount} will be sent to the payment provider. The customer’s card typically reflects it in 1–3 business days.',
        refundModalEffects:
          'Inventory will be restored, coupon usage decremented, loyalty points reversed, and the customer notified by email. This cannot be undone.',
        refundReasonLabel: 'Reason (optional, shown to the customer)',
        refundReasonPlaceholder: 'Out of stock, customer request, duplicate charge…',
        refundNow: 'Refund now',
        refunding: 'Refunding…',
        refundRequested:
          'Refund of {amount} requested via {provider} — reflects in 1–3 business days',
        refundFailed: 'Refund failed',
        refreshRefund: 'Refresh refund status',
        refreshRefundChecking: 'Checking refund…',
        refreshRefundFailed: 'Refund status refresh failed',
        refundStatusCompleted: 'Refund completed — customer card has been credited',
        refundStatusFailed: 'Refund canceled by provider',
        refundStatusPending: 'Refund still pending finance team review',
        refundStatusNoChange: 'The refund status has not changed',
        emailInvoiceSent: 'Invoice email queued',
        emailInvoiceNoEmail: 'Order has no customer email on file',
        emailInvoiceFailed: 'Could not queue invoice email',
        invoiceOpenFailed: 'Could not open invoice',
        manualRefundTitle: 'Mark order as refunded?',
        manualRefundDesc:
          'Confirm only after you have already given the customer their money back. The customer will be told their refund was issued. This records the refund — it does not send any money.',
        manualRefundConfirm: 'Mark refunded',
        manualRefundMethodLabel: 'How did you refund the customer?',
        manualRefundMethods: {
          cash: 'Cash',
          instapay: 'InstaPay',
          bank_transfer: 'Bank transfer',
          store_credit: 'Store credit',
          other: 'Other',
        },
        manualRefundReferenceLabel: 'Reference (optional)',
        manualRefundReferencePlaceholder: 'Transfer number or a short note',
        manualRefundFailed: 'Could not record the refund. Please try again.',
        amountLabel: 'Amount to refund ({currency})',
        amountUpTo: 'Up to {amount}',
        amountInvalid: 'Type an amount up to {amount}',
        amountLoweredCard:
          'Only this amount is sent. Nothing goes back into stock, the coupon stays and the customer gets no email. Loyalty points are taken back in proportion.',
        amountConfirm: 'I am recording {amount}, and this figure is right.',
        amountAboveCap: 'That is more than can be refunded. Nothing was recorded.',
        amountUnconfirmed:
          'The amount to confirm has changed, or this page is old. Reload the page, check the figure and try again. Nothing was recorded.',
        amountLoweredHand:
          'Only this amount is recorded. The order keeps its status, nothing goes back into stock, the coupon stays and the customer gets no email. Loyalty points are taken back in proportion.',
        amountDefaultReason: 'Part refund',
        amountSent: 'Refund of {amount} requested',
        amountAlready: 'A refund of {amount} was already recorded from this window.',
      },
    },
    connection: {
      line: 'No connection, we are trying again.',
      opensByItself: 'This page opens by itself when the connection is back.',
      tryNow: 'Try now',
      trying: 'Trying…',
      signInAgain: 'Sign in again',
    },
    nav: {
      orders: 'Orders',
      logout: 'Sign out',
    },
    install: {
      cta: 'Install app',
      dismiss: 'Not now',
    },
    notifications: {
      title: 'Get new-order alerts',
      body: 'Enable notifications to be pinged the moment a new order arrives.',
      enable: 'Enable',
      enabling: 'Enabling…',
      dismiss: 'Not now',
      enabled: 'Notifications enabled',
      denied: 'Notifications are blocked. Enable them in your browser settings.',
      failed: 'Could not enable notifications. Try again.',
      swNotReady:
        "Couldn't start the app's background worker. Fully close the app and reopen it, then try again.",
      serverError: 'The server rejected the subscription. Please try again, or contact support.',
      iosHint: 'Install the app first (Share → Add to Home Screen), then open it to enable alerts.',
      off: "Order alerts are off on this phone. We're trying again. Check your internet, and look here for new orders until alerts are back.",
      offReopen:
        'Order alerts are off on this phone. Close the app and open it again. Until alerts are back, look here for new orders.',
    },
    notFound: {
      line: "The page you're looking for can't be found.",
      hint: 'Search your orders, or go to a section.',
      searchOrders: 'Search orders',
      orders: 'Orders',
      home: 'Home',
      backToSite: 'Back to the Ebda AI Studio site',
    },
  },
  ar: {
    appName: `طلبات متجر ${BRAND.product.nameAr}`,
    login: {
      title: `طلبات متجر ${BRAND.product.nameAr}`,
      subtitle: 'سجّل دخولك وتابع طلباتك.',
      email: 'البريد الإلكتروني',
      password: 'كلمة المرور',
      submit: 'تسجيل الدخول',
      submitting: 'جارٍ تسجيل الدخول…',
      invalidEmail: 'اكتب بريد إلكتروني صحيح.',
      passwordRequired: 'اكتب كلمة السر.',
      failed: 'معرفناش نسجّل دخولك. جرّب تاني.',
      invalidCredentials: 'البريد الإلكتروني أو كلمة السر مش مظبوطين. راجعهم وجرّب تاني.',
      emailNotVerified: 'لازم تأكد بريدك الإلكتروني الأول. بعتنالك كود.',
      tooManyAttempts: 'محاولات كتير. استنى كام دقيقة وجرّب تاني.',
      invalidCode: 'الكود غلط أو خلص وقته. جرّب تاني.',
      serverError: 'حصلت مشكلة من عندنا. جرّب تاني بعد شوية.',
      signInBusy: 'في صفحة تانية مفتوحة من متجرك لسه بتكمّل تسجيل الدخول. استنى ثواني وجرّب تاني.',
      passkeyRequired:
        'الحساب ده عليه مفتاح مرور، فكلمة السر لوحدها مش كفاية. استخدم «ادخل بمفتاح المرور».',
      passkeySignIn: 'ادخل بمفتاح المرور',
      passkeyOr: 'أو',
      signOutPending: 'تسجيل الخروج الأخير لسه ماكملش. راجع الاتصال بالإنترنت وجرّب تاني.',
      signInAgain: 'سجّل دخولك تاني عشان تكمّل.',
      adminOnly: 'التطبيق ده لفريق المتجر. حسابات العملاء مش بتدخل هنا.',
      rememberMe: 'تذكّرني',
      mfaTitle: 'التحقق بخطوتين',
      mfaSubtitle: 'اكتب الكود المكوّن من 6 أرقام من تطبيق المصادقة (أو كود احتياطي).',
      mfaCodeLabel: 'رمز المصادقة',
      mfaVerify: 'تحقّق',
      mfaCodeRequired: 'اكتب كود المصادقة.',
      back: 'رجوع',
    },
    store: {
      pick: 'المتجر',
      all: 'كل المتاجر',
      none: 'لا توجد متاجر متاحة.',
    },
    orders: {
      title: 'الطلبات',
      empty: 'لا توجد طلبات بعد.',
      emptyFiltered: 'لا توجد طلبات تطابق هذا الفلتر.',
      loading: 'جارٍ تحميل الطلبات…',
      retry: 'إعادة المحاولة',
      error: 'تعذّر تحميل الطلبات.',
      mfaRequired: 'فعّل التحقق بخطوتين (تطبيق مصادقة أو مفتاح مرور) لتعمل على هذا المتجر.',
      mfaAction: 'فعّله الآن',
      refresh: 'تحديث',
      items: 'منتجات',
      oneItem: 'منتج واحد',
      newOrderToast: 'تم استلام طلب جديد',
    },
    dateRange: {
      today: 'اليوم',
      last7: 'آخر 7 أيام',
      last30: 'آخر 30 يومًا',
      custom: 'مخصص',
      from: 'من',
      to: 'إلى',
      apply: 'تطبيق',
    },
    search: {
      placeholder: 'بحث برقم الطلب أو اسم العميل…',
      clear: 'مسح البحث',
      count: 'عدد الطلبات: {count}',
    },
    bulk: {
      selected: '{count} محدّد',
      selectAll: 'اختار كل طلبات الكاش اللي لسه ما اتدفعتش ({count})',
      markPaid: 'تعليم كمدفوع',
      markPaidConfirm: 'تعليم {count} طلب/طلبات كمدفوعة؟',
      processing: 'جارٍ المعالجة…',
      clearSelection: 'مسح',
      markPaidSuccess: 'تم تعليم {count} طلب/طلبات كمدفوعة',
      markPaidError: 'تعذّر تعليم الطلبات كمدفوعة',
      readOnly: 'تحتاج إلى صلاحية إدارة للتعليم الجماعي.',
    },
    missingReceipts: {
      title: 'طلبات مدفوعة من غير إيصال: {count}',
      body: 'الفلوس متسجلة، بس الإيصال ما اتصدرش. منصة ابدأ ستور بتجرّب تاني كل ساعة، وتقدر تجرّب دلوقتي.',
      outOfReach:
        'طلبات اتدفعت من أكتر من {days} يوم: {count}. إعادة المحاولة مش هتقدر تصدّر إيصالاتها. الطلبات لسه متسجلة مدفوعة. لو محتاج إيصال، افتح لوحة إدارة المتجر وابعت رقم الطلب لفريق ابدأ ستور.',
      show: 'اعرض الطلبات',
      hide: 'اخفي الطلبات',
      retry: 'جرّب تاني دلوقتي',
      retrying: 'بنجرّب…',
      paidOn: 'اتدفع {date}',
      tooOld: 'قديم على إعادة المحاولة',
      newestOnly: 'معروض أحدث {shown} من {total}.',
      issued: 'إيصالات اتصدرت: {count}',
      stillMissing: 'إيصالات لسه ما اتصدرتش: {count}.',
      stillMissingNote: 'الطلبات لسه متسجلة مدفوعة، ومنصة ابدأ ستور بتجرّب تاني كل ساعة.',
      retryFailed: 'إعادة المحاولة ما تمّتش. اتأكد من النت وجرّب تاني.',
      loadFailed: 'معرفناش نشوف لو فيه طلبات مدفوعة من غير إيصال.',
    },
    perPage: {
      label: 'لكل صفحة',
    },
    filters: {
      all: 'الكل',
      new: 'جديد',
      awaiting: 'بانتظار إنستاباي',
      paid: 'مدفوع',
      processing: 'قيد التجهيز',
      shipped: 'تم الشحن',
      delivered: 'تم التوصيل',
    },
    action: {
      pending: 'رجّعه قيد الانتظار',
      awaiting_payment_confirmation: 'استنى تأكيد الدفع',
      confirmed: 'أكّد الطلب',
      processing: 'ابدأ تجهيز الطلب',
      shipped: 'سجّل إن الطلب اتشحن',
      delivered: 'سجّل إن الطلب اتسلّم',
      cancelled: 'ألغي الطلب',
      refunded: 'سجّل إن الطلب اترد',
    },
    status: {
      pending: 'جديد',
      awaiting_payment_confirmation: 'بانتظار إنستاباي',
      confirmed: 'مؤكّد',
      processing: 'قيد التجهيز',
      shipped: 'تم الشحن',
      delivered: 'تم التوصيل',
      cancelled: 'ملغى',
      refunded: 'مُسترد',
      disputed: 'فيه نزاع',
    },
    statusOther: 'حالة أخرى',
    instapay: {
      confirm: 'أكّد إن الفلوس وصلت',
      sheetTitle: 'هل وصل التحويل؟',
      sheetBody:
        'أكّد فقط إذا رأيت {amount} في حساب إنستاباي الخاص بك. سيصبح الطلب مؤكداً وجاهزاً للشحن.',
      sheetYes: 'نعم، تم استلام المبلغ',
      sheetNo: 'ليس بعد',
      confirmed: 'تم تأكيد الدفع',
      alreadyConfirmed: 'تم تأكيده من قبل',
      failed: 'تعذّر تأكيد الدفع',
      expired: 'انتهت مهلة التأكيد',
      reference: 'مرجع العميل',
      waiting: 'بانتظار التحويل',
    },
    detail: {
      back: 'رجوع',
      customer: 'العميل',
      phone: 'الهاتف',
      email: 'البريد الإلكتروني',
      address: 'عنوان التوصيل',
      items: 'المنتجات',
      summary: 'الملخّص',
      subtotal: 'المجموع الفرعي',
      tax: 'الضريبة',
      shipping: 'الشحن',
      deliveryFee: 'رسوم التوصيل',
      codFee: 'رسوم الدفع عند الاستلام',
      taxIncluded: 'شامل ضريبة القيمة المضافة',
      discount: 'الخصم',
      coupon: 'كوبون',
      promotion: 'عرض ترويجي',
      loyaltyPoints: 'نقاط الولاء',
      total: 'الإجمالي',
      paidFromWallet: 'مدفوع من المحفظة',
      amountDue: 'المبلغ المستحق',
      notes: 'ملاحظات داخلية',
      customerNotes: 'ملاحظات العميل',
      payment: 'الدفع',
      paymentStatus: 'حالة الدفع',
      paymentMethod: 'طريقة الدفع',
      paymentTransactionId: 'رقم العملية',
      paymentLink: 'رابط الدفع',
      paid: 'مدفوع',
      unpaid: 'غير مدفوع',
      remain: 'المتبقّي: {amount}',
      refunded: 'مسترد',
      disputed: 'متنازع عليه',
      refundedAmount: 'المسترد {amount}',
      partially_refunded: 'مسترد جزئيًا',
      delivery: 'التوصيل',
      deliverTo: 'التوصيل إلى',
      deliverBy: 'يتم التوصيل بواسطة',
      deliverAt: 'تاريخ التوصيل',
      selfShipping: 'شحن ذاتي',
      callCustomer: 'اتصال',
      whatsappCustomer: 'واتساب',
      itemCount: '{count} منتجات',
      viewAll: 'عرض الكل',
      showLess: 'عرض أقل',
      bundleBadge: 'باقة',
      notFound: 'لم يتم العثور على الطلب.',
      updateStatus: 'تحديث الحالة',
      markPaid: 'تعليم كمدفوع',
      updating: 'جارٍ التحديث…',
      statusUpdated: 'تم تحديث الحالة',
      paidMarked: 'تم تعليم الطلب كمدفوع',
      readOnly: 'لديك صلاحية عرض الطلبات فقط.',
      qty: 'الكمية',
      personalisation: 'التخصيص',
      copy: 'انسخ',
      copied: 'اتنسخ',
      timeline: 'مسار الطلب',
      timelineEmpty: 'لا توجد أحداث حتى الآن.',
      timelineLoadFailed: 'تعذّر تحميل مسار الطلب. أغلقه وافتحه مرة أخرى للمحاولة.',
      timelineBy: 'بواسطة {name}',
      openInvoice: 'عرض الفاتورة',
      emailInvoice: 'إرسال الفاتورة بالبريد',
      address_block: 'قطعة',
      address_street: 'شارع',
      address_avenue: 'جادة',
      address_house: 'منزل',
      address_building: 'مبنى',
      address_floor: 'دور',
      address_apt: 'شقة',
      documents: {
        title: 'المستندات',
        empty: 'لم يُصدَر أي مستند لهذا الطلب بعد.',
        loadFailed: 'تعذّر تحميل مستندات هذا الطلب.',
        issued: 'صادر',
        cancelled: 'ملغى',
        types: {
          tax_invoice: 'فاتورة ضريبية',
          receipt: 'إيصال بيع',
          credit_note: 'إشعار دائن',
          refund_receipt: 'إيصال استرداد',
          order_record: 'سجل طلب مؤرشف',
          billing_record: 'سجل فاتورة اشتراك مؤرشف',
        },
      },
      cancelDialog: {
        object: 'الطلب {number}',
        consequence: 'الطلب هيتلغي ومش هتقدر ترجّع حالته.',
        confirmLabel: 'ألغي الطلب',
        keepLabel: 'سيب الأوردر',
      },
      actions: {
        processed: 'تعليم كمُجهَّز',
        cancel: 'إلغاء',
        markPaid: 'تعليم كمدفوع',
        howPaid: 'الفلوس وصلت إزاي؟',
        howPaidDescription: 'هنسجّل إن الطلب ده اتدفع، ومش هتقدر ترجّع الخطوة دي.',
        back: 'رجوع',
        paidCash: 'كاش',
        paidInstapay: 'إنستاباي',
        paidBankTransfer: 'تحويل بنكي',
        paymentLink: 'رابط الدفع',
        paymentLinkExisting: 'رابط الدفع',
        issueNewLink: 'إصدار رابط جديد',
        copyLink: 'نسخ الرابط',
        linkCopied: 'تم نسخ الرابط',
        clipboardError: 'تعذّر الوصول إلى الحافظة — انسخ الرابط يدويًا',
        issueModalTitle: 'إصدار رابط دفع',
        issueModalDesc: 'الطلب {order} — أنشئ رابط دفع لتحصيل المبلغ.',
        copyLinkDesc: 'أنشئ الرابط — انسخه وشاركه عبر واتساب أو البريد أو أي قناة.',
        issuing: 'جارٍ إصدار رابط الدفع…',
        linkGenerated: 'تم إنشاء رابط الدفع',
        paymentUrl: 'رابط الدفع',
        done: 'تم',
        issueLinkFailed: 'فشل إصدار رابط الدفع',
        linkNotConfirmed:
          'دفع العميل اللي فات لسه متأكدش، عشان كده معملناش رابط جديد. جرّب تاني بعد كام دقيقة. لو العميل قال إنه دفع، راجع لوحة مزوّد الدفع الأول.',
        sameLink: 'ده نفس الرابط اللي عندك، ومعملناش رابط جديد.',
        linkInProgress: 'الطلب ده بيتعالج دلوقتي. استنى لحظة وجرّب تاني.',
        refreshPayment: 'تحديث الدفع',
        refreshChecking: 'جارٍ التحقّق…',
        refreshFailed: 'فشل التحديث',
        paymentUpdatedTo: 'تم تحديث حالة الدفع',
        providerStatusNoChange: 'حالة الدفع لم تتغيّر',
        refundViaProvider: 'استرداد عبر المزوّد',
        refundChecking: 'جارٍ الاسترداد…',
        refundModalTitle: 'ترجّع فلوس الطلب {order}؟',
        refundModalDesc:
          'هنبعت لمزوّد الدفع طلب استرداد بمبلغ {amount}. غالبًا بيظهر على كارت العميل خلال 1–3 أيام عمل.',
        refundModalEffects:
          'البضاعة هترجع للمخزون، واستخدام الكوبون ونقط الولاء هيترجعوا، والعميل هيوصله إيميل. مش هتقدر ترجّع الخطوة دي.',
        refundReasonLabel: 'السبب (اختياري، العميل هيشوفه)',
        refundReasonPlaceholder: 'خلص من المخزن، العميل طلب، اتخصم مرتين…',
        refundNow: 'استرد دلوقتي',
        refunding: 'جارٍ الاسترداد…',
        refundRequested: 'تم طلب استرداد {amount} عبر {provider} — يظهر خلال 1–3 أيام عمل',
        refundFailed: 'فشل الاسترداد',
        refreshRefund: 'تحديث حالة الاسترداد',
        refreshRefundChecking: 'جارٍ التحقّق من الاسترداد…',
        refreshRefundFailed: 'فشل تحديث حالة الاسترداد',
        refundStatusCompleted: 'اكتمل الاسترداد — تم إرجاع المبلغ لبطاقة العميل',
        refundStatusFailed: 'أُلغي الاسترداد من المزوّد',
        refundStatusPending: 'الاسترداد لا يزال قيد مراجعة الفريق المالي',
        refundStatusNoChange: 'حالة الاسترداد لم تتغيّر',
        emailInvoiceSent: 'تمت جدولة إرسال الفاتورة',
        emailInvoiceNoEmail: 'لا يوجد بريد عميل مسجّل للطلب',
        emailInvoiceFailed: 'تعذّرت جدولة إرسال الفاتورة',
        invoiceOpenFailed: 'تعذّر فتح الفاتورة',
        manualRefundTitle: 'تسجّل إن الطلب اترد؟',
        manualRefundDesc:
          'أكّد بس بعد ما ترجّع للعميل فلوسه فعلًا. العميل هيتبلّغ إن الاسترداد اتعمل. ده بيسجّل الاسترداد ومش بيبعت أي مبلغ.',
        manualRefundConfirm: 'سجّل إنه اترد',
        manualRefundMethodLabel: 'رجّعت المبلغ للعميل إزاي؟',
        manualRefundMethods: {
          cash: 'كاش',
          instapay: 'إنستاباي',
          bank_transfer: 'تحويل بنكي',
          store_credit: 'رصيد في المتجر',
          other: 'طريقة تانية',
        },
        manualRefundReferenceLabel: 'رقم مرجعي (اختياري)',
        manualRefundReferencePlaceholder: 'رقم التحويل أو ملاحظة قصيرة',
        manualRefundFailed: 'معرفناش نسجّل الاسترداد. جرّب تاني.',
        amountLabel: 'المبلغ اللي هيترد ({currency})',
        amountUpTo: 'بحد أقصى {amount}',
        amountInvalid: 'اكتب مبلغ لحد {amount}',
        amountLoweredCard:
          'المبلغ ده بس اللي هيتبعت. مفيش حاجة هترجع للمخزون، والكوبون هيفضل، والعميل مش هيوصله إيميل. نقط الولاء بتتخصم بنفس النسبة.',
        amountConfirm: 'هسجّل {amount}، والرقم ده صح.',
        amountAboveCap: 'المبلغ أكبر من اللي ينفع يترد. مفيش حاجة اتسجّلت.',
        amountUnconfirmed:
          'الرقم المطلوب تأكيده اتغيّر أو الصفحة قديمة. حدّث الصفحة وراجع الرقم وجرّب تاني. مفيش حاجة اتسجّلت.',
        amountLoweredHand:
          'المبلغ ده بس اللي هيتسجّل. حالة الطلب هتفضل زي ما هي، ومفيش حاجة هترجع للمخزون، والكوبون هيفضل، والعميل مش هيوصله إيميل. نقط الولاء بتتخصم بنفس النسبة.',
        amountDefaultReason: 'استرداد جزئي',
        amountSent: 'طلبنا استرداد {amount}',
        amountAlready: 'اتسجّل قبل كده استرداد {amount} من الشاشة دي.',
      },
    },
    connection: {
      line: 'مفيش اتصال، وبنحاول تاني.',
      opensByItself: 'الصفحة هتفتح لوحدها أول ما الاتصال يرجع.',
      tryNow: 'جرّب دلوقتي',
      trying: 'بنحاول…',
      signInAgain: 'سجّل دخولك تاني',
    },
    nav: {
      orders: 'الطلبات',
      logout: 'تسجيل الخروج',
    },
    install: {
      cta: 'تثبيت التطبيق',
      dismiss: 'ليس الآن',
    },
    notifications: {
      title: 'تنبيهات الطلبات الجديدة',
      body: 'فعّل الإشعارات لتصلك تنبيهات فور وصول طلب جديد.',
      enable: 'تفعيل',
      enabling: 'جارٍ التفعيل…',
      dismiss: 'ليس الآن',
      enabled: 'تم تفعيل الإشعارات',
      denied: 'الإشعارات محظورة. فعّلها من إعدادات المتصفح.',
      failed: 'تعذّر تفعيل الإشعارات. حاول مرة أخرى.',
      swNotReady:
        'تعذّر تشغيل خدمة التطبيق في الخلفية. أغلق التطبيق تمامًا ثم أعد فتحه وحاول مجددًا.',
      serverError: 'رفض الخادم الاشتراك. حاول مرة أخرى أو تواصل مع الدعم.',
      iosHint: 'ثبّت التطبيق أولًا (مشاركة ← إضافة إلى الشاشة الرئيسية) ثم افتحه لتفعيل التنبيهات.',
      off: 'تنبيهات الطلبات واقفة على الموبايل ده. بنجرّب تاني. اتأكد من النت، وتابع الطلبات الجديدة من هنا لحد ما التنبيهات ترجع.',
      offReopen:
        'تنبيهات الطلبات واقفة على الموبايل ده. اقفل التطبيق وافتحه تاني. ولحد ما التنبيهات ترجع، تابع الطلبات الجديدة من هنا.',
    },
    notFound: {
      line: 'الصفحة اللي بتدوّر عليها مش موجودة.',
      hint: 'دوّر في طلباتك، أو روح لأي قسم.',
      searchOrders: 'دوّر في الطلبات',
      orders: 'الطلبات',
      home: 'الرئيسية',
      backToSite: 'ارجع لموقع ابدأ ستوديو للذكاء الاصطناعي',
    },
  },
};
