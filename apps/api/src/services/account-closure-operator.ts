import { AppError } from '../middleware/error-handler';
import { getAccountsBrief } from '../lib/identity-client';

/** Shown as is by the admin's close-account panel. */
const PLATFORM_ADMIN_CANNOT_CLOSE_MESSAGE =
  'حساب أدمن المنصة مينفعش يتقفل من هنا. اللي بيشيله هو مشغّل المنصة. / A platform admin account cannot be closed here. The platform operator removes it.';

export const platformAdminCannotClose = () =>
  new AppError(409, 'OPERATOR_ONLY', PLATFORM_ADMIN_CANNOT_CLOSE_MESSAGE);

/**
 * A platform admin's account is never closed by its own holder: the platform would lose an operator. Decided by the ACCOUNT's
 * role, not the token's: without the second sign-in step an admin's token reads as a merchant. A failed read refuses too.
 */
export async function refusePlatformAdmin(userId: string): Promise<void> {
  if ((await getAccountsBrief([userId]))[0]?.role === 'super_admin')
    throw platformAdminCannotClose();
}
