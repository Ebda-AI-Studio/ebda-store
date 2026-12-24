import type { RequestHandler } from 'express';

/**
 * Every limiter of middleware/security, letting each request through. A test that mocks that
 * module spreads this first, so a route that starts using another limiter does not stop the
 * test file from loading. security-mock-guard.test.ts fails when a limiter is missing here.
 */
const open = (): RequestHandler => (_req, _res, next) => next();

export const openLimiters = {
  authLimiter: open(),
  authIpFailureLimiter: open(),
  authIpAllLimiter: open(),
  storeMissLimiter: open(),
  publicSearchLimiter: open(),
  passkeyBeginLimiter: open(),
  passkeyFinishLimiter: open(),
  passkeyStepUpLimiter: open(),
  resetEmailLimiter: open(),
  authEmailAddressLimiter: open(),
  verifyEmailLimiter: open(),
  merchantSignupIpLimiter: open(),
  merchantSignupIpVelocityLimiter: open(),
  merchantSignupSubnetVelocityLimiter: open(),
  refreshLimiter: open(),
  refreshIpLimiter: open(),
  writeLimiter: open(),
  checkoutWriteLimiter: open(),
  adminSearchLimiter: open(),
  receiptReadLimiter: open(),
  adminReadLimiter: open(),
  adminPollLimiter: open(),
  assistantActionLimiter: open(),
  exportLimiter: open(),
  internalBridgeLimiter: open(),
  paymentLimiter: open(),
  instapayReadLimiter: open(),
  uploadLimiter: open(),
  catalogImportStoreLimiter: open(),
  shopifyImportStoreLimiter: open(),
  dailyUploadLimiter: open(),
  publicLimiter: open(),
  storeResolveLimiter: open(),
  cartLimiter: open(),
  newsletterLimiter: open(),
  whatsappConsentUserLimiter: open(),
  whatsappConsentStoreLimiter: open(),
  couponValidateLimiter: open(),
  couponAttemptLimiter: open(),
  couponValidateDistinctLimiter: open(),
  guestReturnIpLimiter: open(),
  guestReturnOrderLimiter: open(),
  promotionPreviewLimiter: open(),
  promotionBrowsePreviewLimiter: open(),
  viewIngestLimiter: open(),
  publicTenantLimiter: open(),
  whenSearching: (limiter: RequestHandler) => limiter,
  hasSearchTerm: () => false,
};
