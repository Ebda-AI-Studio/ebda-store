/**
 * API error codes the campaign editor translates (`campaigns.errors.<key>`).
 * Any other code falls back to the API's raw English `error.message`, so every
 * 4xx code campaign.routes.ts can return to this editor belongs here —
 * pinned by campaignErrorKeys.test.ts, which reads the route's own throws.
 */
export const CAMPAIGN_ERROR_KEYS: Record<string, string> = {
  DAILY_CAP_EXCEEDED: 'dailyCapExceeded',
  EMPTY_AUDIENCE: 'emptyAudience',
  CAMPAIGN_NOBODY_LEFT: 'nobodyLeft',
  CAMPAIGN_INCOMPLETE: 'campaignIncomplete',
  INVALID_SCHEDULE: 'invalidSchedule',
  CAMPAIGN_QUEUE_UNREACHABLE: 'queueUnreachable',
  FEATURE_DISABLED: 'featureDisabled',
  CAMPAIGN_NOT_DRAFT: 'notDraft',
  CAMPAIGN_NOT_EDITABLE: 'notEditable',
  // Still reachable on a race (the campaign flipped to `sending`, or mailed,
  // between page load and click) even though the button is hidden (#2082).
  CAMPAIGN_NOT_DELETABLE: 'notDeletable',
  CAMPAIGN_HAS_SEND_HISTORY: 'hasSendHistory',
  CAMPAIGN_NOT_CANCELLABLE: 'notCancellable',
  NO_ADMIN_EMAIL: 'noAdminEmail',
};

/**
 * Why ONE person did not get the mail: the codes the send job leaves on a recipient (`campaigns.recipientReason.<key>`).
 * Anything else is the mail service's own (English) answer: the page says "could not be sent" and shows that answer below.
 */
export const CAMPAIGN_RECIPIENT_REASON_KEYS: Record<string, string> = {
  SEND_STARTED: 'sendStarted',
  SEND_OUTCOME_UNKNOWN: 'outcomeUnknown',
  CONSENT_WITHDRAWN_BEFORE_SEND: 'consentWithdrawn',
  CONSENT_SCOPE_CART_ONLY_BEFORE_SEND: 'cartRemindersOnly',
  CANCELLED: 'cancelled',
  SEND_JOB_FAILED: 'sendJobFailed',
  SEND_WINDOW_EXHAUSTED: 'windowExhausted',
};

/**
 * Why a campaign stopped: the `lastError` codes the send job and its sweep leave behind (same `campaigns.errors` texts),
 * for the list and the campaign page. An unknown code is shown as it is, so a new one is still visible.
 */
export const CAMPAIGN_LAST_ERROR_KEYS: Record<string, string> = {
  DAILY_CAP_EXCEEDED: 'dailyCapExceeded',
  EMPTY_AUDIENCE: 'emptyAudience',
  SEND_JOB_FAILED: 'sendJobFailed',
  ALL_RECIPIENTS_FAILED: 'allRecipientsFailed',
  SEND_STALLED: 'sendStalled',
  STORE_NOT_OPERATIONAL: 'storePaused',
};
