/** What the shopper reads when the server opens no new payment (PAY-CHECK-BEFORE-RETRY-1222), as [en, ar]. */
export const PAY_REFUSAL_WORDS: Record<string, [string, string]> = {
  PAYMENT_NOT_CONFIRMED: [
    'We could not confirm your earlier payment yet, so we did not open a new one. Try again in a few minutes. If money was already taken, contact the store before you pay again.',
    'لسه مقدرناش نتأكد من الدفع اللي فات، عشان كده مفتحناش دفع جديد. جرّب تاني بعد كام دقيقة. لو الفلوس اتخصمت منك، كلّم المتجر قبل ما تدفع تاني.',
  ],
  // a second tap while the first is still running: a cash order has no earlier payment to speak of
  PAYMENT_IN_PROGRESS: [
    'Your order is still being confirmed. Try again in a few minutes.',
    'طلبك لسه بيتأكد. جرّب تاني بعد كام دقيقة.',
  ],
};
