'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  INSTAPAY_RECEIPT_MAX_BYTES,
  INSTAPAY_RECEIPT_MIME_TYPES,
  normalizeInstapayReference,
  toAsciiDigits,
  tryToMinor,
} from '@ebda/shared';
import type { InstapayReceiptView } from '@ebda/shared';
import { Button } from '@ebda/ui';
import { api } from '@/lib/api';
import { useLanguage } from '../../../contexts/LanguageContext';
import { useLocalePrice } from '../../../hooks/useLocalePrice';

export interface InstapayProof {
  receiptId: string;
  status: 'draft' | 'submitted' | 'approved' | 'rejected' | 'voided';
  reviewNote: string | null;
  submittedAt: string | null;
  reviewedAt: string | null;
}

const POLL_MS = 2000;
const MAX_POLLS = 15; // ~30 s, then manual entry

interface FormState {
  amount: string;
  reference: string;
  transferDate: string;
  transferTime: string;
  payerName: string;
  payerAddress: string;
  payerMobile: string;
  payerBank: string;
  receiverName: string;
  receiverHandle: string;
  receiverMobile: string;
  note: string;
}

type FieldErrors = Partial<Record<keyof FormState, string>>;

const EMPTY: FormState = {
  amount: '',
  reference: '',
  transferDate: '',
  transferTime: '',
  payerName: '',
  payerAddress: '',
  payerMobile: '',
  payerBank: '',
  receiverName: '',
  receiverHandle: '',
  receiverMobile: '',
  note: '',
};

function prefill(r: InstapayReceiptView | null): FormState {
  const x = r?.extractionStatus === 'done' ? r.extracted : null;
  if (!x) return EMPTY;
  return {
    amount: x.amountMinor ? (x.amountMinor / 100).toFixed(2) : '',
    reference: x.reference ?? '',
    transferDate: x.transferDate ?? '',
    transferTime: x.transferTime ?? '',
    payerName: x.payerName ?? '',
    payerAddress: x.payerAddress ?? '',
    payerMobile: x.payerMobile ?? '',
    payerBank: x.payerBank ?? '',
    receiverName: x.receiverName ?? '',
    receiverHandle: x.receiverHandle ?? '',
    receiverMobile: x.receiverMobile ?? '',
    note: x.note ?? '',
  };
}

/**
 * The shopper's receipt flow: upload the transfer screenshot, check the details the
 * system read from it, send. The STORE OWNER reviews it; nothing is confirmed here.
 */
export function InstapayReceiptUploader({
  orderId,
  proof,
  expectedAmountMinor,
  onSubmitted,
}: {
  orderId: string;
  proof: InstapayProof | null;
  /** What the order costs, so a receipt for another amount is pointed out kindly before it is sent. */
  expectedAmountMinor?: number;
  /** Called once the receipt is sent, so the card reloads the order view. */
  onSubmitted: () => void;
}) {
  const { t } = useLanguage();
  const formatPrice = useLocalePrice();
  const [receipt, setReceipt] = useState<InstapayReceiptView | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY);
  const [uploading, setUploading] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // The receipt just sent, by id: once the store refuses THAT one, "nothing else to do" is no longer true.
  const [sentId, setSentId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const polls = useRef(0);
  const [pollTick, setPollTick] = useState(0);
  const prefilledFor = useRef<string | null>(null);
  const resumedFor = useRef<string | null>(null);
  const [resumed, setResumed] = useState(false);

  const base = `/payments/instapay/${orderId}/receipt`;

  const errorCopy = useCallback(
    (code: string | undefined): string => {
      switch (code) {
        case 'DUPLICATE_REFERENCE':
          return t(
            'This transfer reference was already used for another payment. Check the reference, or contact the store.',
            'مرجع التحويل ده اتستخدم قبل كده في دفعة تانية. راجع المرجع أو كلّم المتجر.'
          );
        case 'INVALID_FILE_TYPE':
          return t(
            'Please upload a JPG, PNG or WebP image.',
            'ارفع صورة بصيغة JPG أو PNG أو WebP.'
          );
        case 'FILE_TOO_LARGE':
          return t('The image is larger than 8 MB.', 'حجم الصورة أكبر من 8 ميجا.');
        case 'TOO_MANY_RECEIPTS':
        case 'RATE_LIMITED':
          return t(
            'Too many attempts. Please wait a few minutes and try again.',
            'محاولات كتير. استنى كام دقيقة وجرّب تاني.'
          );
        case 'PRIVATE_STORAGE_NOT_CONFIGURED':
          return t(
            'Receipt upload is not available for this store right now. Please contact the store.',
            'رفع الإيصال مش متاح للمتجر ده دلوقتي. كلّم المتجر.'
          );
        default:
          return t('Something went wrong. Please try again.', 'حصل خطأ. جرّب تاني.');
      }
    },
    [t]
  );

  // Poll the AI read until it settles (or give up and let the shopper type it).
  const receiptId = receipt?.id;
  const pending = receipt?.extractionStatus === 'pending' && !timedOut;
  useEffect(() => {
    if (!receiptId || !pending) return;
    const timer = setTimeout(async () => {
      polls.current += 1;
      try {
        const res = await api.get<{ receipt: InstapayReceiptView }>(`${base}/${receiptId}`);
        if (res.success && res.data?.receipt) setReceipt(res.data.receipt);
      } catch {
        // Network blip: the next poll is scheduled below, until the cap.
      }
      if (polls.current >= MAX_POLLS) setTimedOut(true);
      // A refused (429) or failed poll leaves `receipt` unchanged, so without this the effect never re-ran and the page
      // stayed on "reading" for good (QA 2026-12-07). Every attempt schedules the next one.
      else setPollTick(n => n + 1);
    }, POLL_MS);
    return () => clearTimeout(timer);
  }, [receiptId, pending, base, receipt, pollTick]);

  // A receipt uploaded but never sent (the shopper reloaded, or came back from the WhatsApp link): pick it up again,
  // so the form and its Send button are back and the shopper is not asked to upload twice.
  const draftId = proof?.status === 'draft' ? proof.receiptId : null;
  useEffect(() => {
    if (!draftId || receipt || resumedFor.current === draftId) return;
    resumedFor.current = draftId;
    void (async () => {
      try {
        const res = await api.get<{ receipt: InstapayReceiptView }>(`${base}/${draftId}`);
        if (res.success && res.data?.receipt && res.data.receipt.status === 'draft') {
          polls.current = 0;
          setResumed(true);
          setReceipt(res.data.receipt);
        }
      } catch {
        // Could not fetch it: the upload box stays, the shopper can upload again.
      }
    })();
  }, [draftId, receipt, base]);

  // Fill the form once, when the read settles.
  useEffect(() => {
    if (!receipt || receipt.extractionStatus === 'pending') return;
    if (prefilledFor.current === receipt.id) return;
    prefilledFor.current = receipt.id;
    setForm(prefill(receipt));
  }, [receipt]);

  async function onFile(file: File | undefined) {
    if (!file) return;
    setError(null);
    if (!(INSTAPAY_RECEIPT_MIME_TYPES as readonly string[]).includes(file.type)) {
      setError(errorCopy('INVALID_FILE_TYPE'));
      return;
    }
    if (file.size > INSTAPAY_RECEIPT_MAX_BYTES) {
      setError(errorCopy('FILE_TOO_LARGE'));
      return;
    }
    setUploading(true);
    try {
      const body = new FormData();
      body.append('file', file);
      const res = await api.postForm<{ receipt: InstapayReceiptView }>(base, body);
      if (res.success && res.data?.receipt) {
        polls.current = 0;
        prefilledFor.current = null;
        setTimedOut(false);
        setReceipt(res.data.receipt);
      } else {
        setError(errorCopy(res.error?.code));
      }
    } catch {
      setError(errorCopy(undefined));
    } finally {
      setUploading(false);
    }
  }

  const set = (k: keyof FormState) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setForm(f => ({ ...f, [k]: e.target.value }));
    setFieldErrors(prev => ({ ...prev, [k]: undefined }));
  };

  /** Each message stands at its field and the first one gets the focus, so pressing Send never looks dead. */
  function showFieldErrors(errors: FieldErrors) {
    setFieldErrors(errors);
    const first = (Object.keys(EMPTY) as (keyof FormState)[]).find(k => errors[k]);
    if (first) document.getElementById(`ip-${first}`)?.focus();
  }

  async function submit() {
    if (!receipt) return;
    setError(null);
    const amountMinor = tryToMinor(toAsciiDigits(form.amount).replace(/[\s,]/g, ''));
    const reference = normalizeInstapayReference(form.reference);
    const errors: FieldErrors = {};
    if (!amountMinor || amountMinor <= 0)
      errors.amount = t('Write the amount you transferred.', 'اكتب المبلغ اللي حوّلته.');
    if (!reference)
      errors.reference = t(
        'The transfer reference is 8 to 20 digits, with no letters.',
        'مرجع التحويل من 8 لـ 20 رقم، من غير حروف.'
      );
    if (!form.transferDate)
      errors.transferDate = t('Choose the transfer date.', 'اختار تاريخ التحويل.');
    if (!form.transferTime)
      errors.transferTime = t('Choose the transfer time.', 'اختار وقت التحويل.');
    if (!form.payerName.trim())
      errors.payerName = t(
        'Write the sender name as shown on the receipt.',
        'اكتب اسم المُحوِّل زي ما هو مكتوب في الإيصال.'
      );
    if (!amountMinor || !reference || Object.keys(errors).length > 0) {
      showFieldErrors(errors);
      return;
    }
    setFieldErrors({});
    const opt = (v: string) => (v.trim() ? v.trim() : null);
    setSubmitting(true);
    try {
      const res = await api.post<{ receipt: InstapayReceiptView }>(`${base}/${receipt.id}/submit`, {
        amountMinor,
        reference,
        transferDate: form.transferDate,
        transferTime: form.transferTime,
        payerName: form.payerName.trim(),
        payerAddress: opt(form.payerAddress),
        payerMobile: opt(form.payerMobile),
        payerBank: opt(form.payerBank),
        receiverName: opt(form.receiverName),
        receiverHandle: opt(form.receiverHandle),
        receiverMobile: opt(form.receiverMobile),
        note: opt(form.note),
      });
      if (res.success) {
        setSentId(receipt.id);
        setReceipt(null);
        onSubmitted();
      } else if (res.error?.code === 'DUPLICATE_REFERENCE') {
        showFieldErrors({ reference: errorCopy('DUPLICATE_REFERENCE') });
      } else {
        setError(errorCopy(res.error?.code));
      }
    } catch {
      setError(errorCopy(undefined));
    } finally {
      setSubmitting(false);
    }
  }

  const refused = proof?.status === 'rejected' && proof.receiptId === sentId;
  const reviewing = (sentId !== null && !refused) || proof?.status === 'submitted';
  if (reviewing) {
    return (
      <div className="mt-4 rounded-lg border bg-muted/40 p-3" data-testid="instapay-review-notice">
        <p className="text-sm font-medium text-foreground">
          {t('Your receipt was sent.', 'الإيصال اتبعت.')}
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          {t('The store owner will review your transfer.', 'صاحب المتجر هيراجع التحويل')}
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          {t(
            'The store checks the transfer and confirms your order. There is nothing else to do, and your order stays held for you until the store confirms.',
            'المتجر هيتأكد من التحويل ويأكد طلبك. مفيش حاجة تانية مطلوبة منك، وطلبك هيفضل محجوز ليك لحد ما المتجر يتأكد.'
          )}
        </p>
      </div>
    );
  }

  const field = (key: keyof FormState, label: string, opts?: { type?: string; dir?: 'ltr' }) => (
    <div>
      <label className="text-xs text-muted-foreground" htmlFor={`ip-${key}`}>
        {label}
      </label>
      <input
        id={`ip-${key}`}
        type={opts?.type ?? 'text'}
        value={form[key]}
        onChange={set(key)}
        dir={opts?.dir}
        aria-invalid={fieldErrors[key] ? true : undefined}
        aria-describedby={fieldErrors[key] ? `ip-${key}-error` : undefined}
        className="mt-1 min-h-11 w-full scroll-mt-24 rounded-md border border-input bg-background px-3 text-base aria-[invalid=true]:border-destructive sm:text-sm"
      />
      {fieldErrors[key] && (
        <p id={`ip-${key}-error`} className="mt-1 text-sm text-destructive-ink">
          {fieldErrors[key]}
        </p>
      )}
    </div>
  );

  const reading = !!receipt && receipt.extractionStatus === 'pending' && !timedOut;
  const showForm = !!receipt && !reading;
  const readFailed = showForm && (receipt.extractionStatus !== 'done' || !receipt.extracted);
  const typedMinor = tryToMinor(toAsciiDigits(form.amount).replace(/[\s,]/g, ''));
  const amountDiffers =
    showForm &&
    !readFailed &&
    expectedAmountMinor !== undefined &&
    !!typedMinor &&
    typedMinor !== expectedAmountMinor;

  return (
    <div className="mt-4" data-testid="instapay-receipt">
      {proof?.status === 'rejected' && (
        <div
          className="mb-3 rounded-lg border border-destructive/40 p-3"
          data-testid="instapay-proof-rejected"
        >
          <p className="text-sm font-medium text-destructive-ink">
            {t('The store did not accept this transfer.', 'المتجر مقبلش التحويل ده.')}
          </p>
          {proof.reviewNote && (
            <p className="mt-1 text-sm text-foreground">
              {t('Reason', 'السبب')}: {proof.reviewNote}
            </p>
          )}
          <p className="mt-1 text-xs text-muted-foreground">
            {t('You can upload the right receipt below.', 'تقدر ترفع الإيصال الصح تحت.')}
          </p>
        </div>
      )}

      {!receipt && (
        <>
          <label className="text-sm font-medium text-foreground" htmlFor="instapay-receipt-file">
            {t('After you transfer, upload the receipt', 'بعد التحويل، ارفع صورة الإيصال')}
          </label>
          <input
            id="instapay-receipt-file"
            type="file"
            accept={INSTAPAY_RECEIPT_MIME_TYPES.join(',')}
            disabled={uploading}
            onChange={e => void onFile(e.target.files?.[0])}
            className="mt-1 block min-h-11 w-full text-base sm:text-sm"
          />
          <p className="mt-1 text-xs text-muted-foreground">
            {t(
              'JPG, PNG or WebP, up to 8 MB. The store owner reviews it.',
              'JPG أو PNG أو WebP، لحد 8 ميجا. صاحب المتجر هو اللي بيراجعه.'
            )}
          </p>
          <p className="mt-1 text-xs text-muted-foreground" data-testid="instapay-receipt-notice">
            {t(
              "We read only the amount, reference and time from the image, plus a yes or no on whether it was sent to the store's InstaPay account, on our own hosting provider (Cloudflare), never by a third-party AI service. The store keeps the image with the order as proof of payment, for as long as the law requires.",
              'بنقرا من الصورة المبلغ والرقم المرجعي والوقت بس، وكمان إجابة بنعم أو لأ: التحويل راح لحساب إنستاباي بتاع المتجر ولا لأ، على مزوّد الاستضافة بتاعنا (Cloudflare)، ومن غير أي خدمة ذكاء اصطناعي تانية. المتجر بيحتفظ بالصورة مع الطلب كإثبات للدفع، للمدة اللي القانون بيطلبها.'
            )}
          </p>
          {uploading && (
            <p className="mt-1 text-xs text-muted-foreground">{t('Uploading…', 'بنرفع…')}</p>
          )}
        </>
      )}

      {receipt && (
        <p
          className="mb-2 rounded-lg border bg-muted/40 p-3 text-sm text-foreground"
          role="status"
          data-testid={resumed ? 'instapay-draft-notice' : 'instapay-received'}
        >
          {resumed
            ? t(
                'You uploaded a receipt but it is not sent to the store yet. Check the details and press Send receipt.',
                'رفعت إيصال قبل كده بس لسه مااتبعتش للمتجر. راجع البيانات واضغط «أرسل الإيصال».'
              )
            : t(
                'We received your receipt. It is not sent to the store yet.',
                'وصلنا الإيصال بتاعك. لسه مااتبعتش للمتجر.'
              )}
        </p>
      )}

      {reading && (
        <p className="text-sm text-muted-foreground" data-testid="instapay-reading">
          {t('Reading your receipt…', 'بنقرا الإيصال…')}
        </p>
      )}

      {showForm && (
        <div className="space-y-3" data-testid="instapay-receipt-form">
          <p className="text-sm text-muted-foreground">
            {readFailed
              ? t(
                  'We could not read it automatically — please fill in the details.',
                  'معرفناش نقرا الإيصال تلقائي — من فضلك املا البيانات.'
                )
              : t(
                  'Check the details below against your receipt and correct anything that is wrong.',
                  'راجع البيانات دي على الإيصال وصحّح أي حاجة غلط.'
                )}
          </p>
          <p className="text-sm text-muted-foreground" data-testid="instapay-next-steps">
            {t(
              'Then press Send receipt before the time shown above. The store confirms your order after it checks the transfer, and once you have sent it your order stays held for you until the store decides.',
              'وبعدها اضغط «أرسل الإيصال» قبل الميعاد اللي فوق. المتجر هيتأكد من التحويل ويأكد طلبك، ولما تبعته طلبك هيفضل محجوز ليك لحد ما المتجر يقرر.'
            )}
          </p>
          {field('amount', t('Amount (EGP)', 'المبلغ (ج.م)'), { dir: 'ltr' })}
          {amountDiffers && expectedAmountMinor !== undefined && typedMinor && (
            <p
              className="rounded-md border border-warning/40 bg-warning/10 p-2 text-sm text-warning-ink"
              role="status"
              data-testid="instapay-amount-note"
            >
              {t(
                `The amount on the receipt (${formatPrice(typedMinor)}) is different from the order amount (${formatPrice(expectedAmountMinor)}). Check the amount above. If it is right, you can still send it and the store will check it.`,
                `المبلغ المكتوب في الإيصال (${formatPrice(typedMinor)}) مختلف عن مبلغ الطلب (${formatPrice(expectedAmountMinor)}). راجع خانة المبلغ فوق. لو هو صح تقدر تبعته برضه والمتجر هيراجعه.`
              )}
            </p>
          )}
          {field('reference', t('Transfer reference', 'مرجع التحويل'), { dir: 'ltr' })}
          <div className="grid grid-cols-2 gap-2">
            {field('transferDate', t('Date', 'التاريخ'), { type: 'date', dir: 'ltr' })}
            {field('transferTime', t('Time', 'الوقت'), { type: 'time', dir: 'ltr' })}
          </div>
          {field('payerName', t('Sender name (as shown)', 'اسم المُحوِّل (زي ما هو مكتوب)'))}
          {field('payerAddress', t('Sender InstaPay address', 'عنوان إنستاباي للمُحوِّل'), {
            dir: 'ltr',
          })}
          {field('payerMobile', t('Sender mobile', 'موبايل المُحوِّل'), { dir: 'ltr' })}
          {field('payerBank', t('Sender bank', 'بنك المُحوِّل'))}
          {field('receiverName', t('Receiver name', 'اسم المستلم'))}
          {field('receiverHandle', t('Receiver InstaPay address', 'عنوان إنستاباي للمستلم'), {
            dir: 'ltr',
          })}
          {field('receiverMobile', t('Receiver mobile', 'موبايل المستلم'), { dir: 'ltr' })}
          {field('note', t('Note', 'ملاحظة'))}
          <Button
            type="button"
            className="min-h-11 w-full"
            onClick={() => void submit()}
            disabled={submitting}
          >
            {t('Send receipt', 'أرسل الإيصال')}
          </Button>
        </div>
      )}

      {error && (
        <p className="mt-2 text-xs text-destructive-ink" role="alert" data-testid="instapay-error">
          {error}
        </p>
      )}
    </div>
  );
}
