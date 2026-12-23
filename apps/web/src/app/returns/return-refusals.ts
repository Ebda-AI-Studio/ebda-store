/** Answers that judged the order itself: trying again cannot change them. Both return forms read this one list. */
export const FINAL_RETURN_REFUSALS = [
  'INVALID_ORDER',
  'INVALID_ITEM',
  'INVALID_BUNDLE_GROUP',
  'NO_ITEMS',
  'RETURNS_NEED_DO_STORE',
];

/** No answer at all: the request may have arrived, so neither form says it was not sent. */
export const isUnanswered = (code: string | undefined) =>
  code === 'NETWORK_ERROR' || code === 'TIMEOUT';
