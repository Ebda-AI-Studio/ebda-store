import { localizedReviewNote } from '@ebda/shared';

/**
 * The note on a rejected subscription receipt, shown on billing in the merchant's language. The mapping lives in ONE place,
 * `@ebda/shared` (`localizedReviewNote`), because three surfaces show the same note: this page (the rejected-receipt notice and the
 * claims list), the in-app bell notice and the e-mail (apps/api billing-notify.ts and email-templates/subscription-billing.ts).
 * It never reaches a charge's failure reason.
 */
export const localizedReason = localizedReviewNote;
