import logger from '../lib/logger';
import { storeWriter } from '../lib/repo-factory';
import { EmailService } from './email.service';
import { isSuppressedRecipientError } from './mail-transport';
import { isUndeliverableAddress } from '../lib/undeliverable-email';

type WelcomeOutcome = 'sent' | 'failed' | 'skipped';

/**
 * Row 3638: the signup welcome mail was fire-and-forget with only a log line on failure, so a lost mail was invisible to the merchant (and to
 * us: nothing said whether the call ran at all). This sends it AND records the outcome on the subscriber row (`sent` / `failed` + when),
 * which the admin Newsletter list shows. It never throws: the shopper already has their answer, and a failed record must not turn into an error.
 * Await it where the request can end (Workers: pass it to `cfWaitUntil`).
 */
export async function sendAndRecordNewsletterWelcome(
  storeId: string,
  email: string,
  language: 'en' | 'ar' | undefined
): Promise<WelcomeOutcome> {
  let outcome: WelcomeOutcome = isUndeliverableAddress(email) ? 'skipped' : 'sent'; // a `.invalid` placeholder can never receive mail: nothing is sent, so it is not 'sent'
  try {
    if (outcome === 'sent') await EmailService.sendWelcome(storeId, { email, name: '' }, language);
  } catch (err) {
    if (isSuppressedRecipientError(err)) {
      // The provider refused the address (bounce / complaint list): nothing was sent and nothing is wrong. Not 'sent', not 'failed'.
      outcome = 'skipped';
      logger.info({ storeId }, '[NEWSLETTER] welcome email skipped: recipient suppressed');
    } else {
      outcome = 'failed';
      logger.warn(
        { err: err instanceof Error ? err.message : 'unknown', storeId },
        '[NEWSLETTER] welcome email failed'
      );
    }
  }
  try {
    const writer = await storeWriter(storeId);
    await writer.newsletterSubscriber.updateMany({
      where: { storeId, email },
      data: { welcomeEmailStatus: outcome, welcomeEmailAt: new Date() },
    });
  } catch (err) {
    logger.warn(
      { err: err instanceof Error ? err.message : 'unknown', storeId, outcome },
      '[NEWSLETTER] could not record the welcome email outcome'
    );
  }
  return outcome;
}
