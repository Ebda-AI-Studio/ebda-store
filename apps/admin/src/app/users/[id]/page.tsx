'use client';

import { useInlineFormGuard } from '@/hooks/useInlineFormGuard';
import { storeTimeZone } from '@/lib/store-time';
import { useEffect, useState, useCallback } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { useToast } from '@ebda/ui';
import { Button } from '@/components/ui/Button';
import { AdminLayout } from '../../../components/AdminLayout';
import { Toggle } from '../../../components/Toggle';
import { PasswordRules } from '@/components/auth/PasswordRules';
import { isStrongPassword, passwordRefusalKey } from '../../../lib/onboarding-validation';
import { apiGet, apiPut, apiDelete } from '../../../lib/api';
import { useT } from '@/i18n/useT';
import { initials, useAccountName } from '@/lib/people';
import { OrderStatusBadge } from '@/components/OrderStatusBadge';
import { LegalAcceptancesPanel } from '../../../components/legal/LegalAcceptancesPanel';
import { intlLocaleForUi } from '@/lib/format';
import { FIELD_CLASSES, TYPE } from '@/components/ui/tokens';

interface UserDetail {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  /** What the server sent. NOT narrowed: an unsupported value must render as unknown, never as `customer`. */
  role: string;
  status: 'active' | 'inactive' | 'suspended';
  isActive: boolean;
  createdAt: string;
  lastLoginAt: string | null;
  registeredPhone?: string | null;
  stores?: { id: string; name: string; slug: string }[];
}

const KNOWN_ROLES = ['customer', 'store_admin', 'super_admin', 'staff'] as const;
const isKnownRole = (r: unknown): r is (typeof KNOWN_ROLES)[number] =>
  typeof r === 'string' && (KNOWN_ROLES as readonly string[]).includes(r);

export default function UserDetailPage() {
  const t = useT('users.detail');
  const tCommon = useT('common');
  const accountName = useAccountName();
  const params = useParams();
  const userId = params?.id as string;

  const [user, setUser] = useState<UserDetail | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveMessage, setSaveMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Edit form state
  const [editRole, setEditRole] = useState<string>('');
  const [editStatus, setEditStatus] = useState<string>('active');
  const [editFirstName, setEditFirstName] = useState<string>('');
  const [editLastName, setEditLastName] = useState<string>('');
  const [editEmail, setEditEmail] = useState<string>('');
  const [editPassword, setEditPassword] = useState<string>('');
  const [confirmPassword, setConfirmPassword] = useState<string>('');
  // The password rows turn red only after a refused save, never while typing.
  const [passwordTried, setPasswordTried] = useState(false);
  // The server copy (re-set after every load and save, together with the fields) is the baseline key, so a saved
  // edit is clean again and the snapshot is taken when the fields were last filled from the server.
  useInlineFormGuard(
    user !== null,
    { editRole, editStatus, editFirstName, editLastName, editEmail, editPassword, confirmPassword },
    user
      ? `${user.id}:${user.role}:${user.status}:${user.firstName}:${user.lastName}:${user.email}`
      : null
  );
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const router = useRouter();
  const { success: toastSuccess, error: toastError } = useToast();

  function formatDate(dateString: string | null) {
    if (!dateString) return t('neverLoggedIn');
    return new Date(dateString).toLocaleDateString(intlLocaleForUi(), {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: storeTimeZone(),
    });
  }

  const fetchUser = useCallback(async () => {
    if (!userId) return;
    setIsLoading(true);
    setError(null);
    try {
      const { data, error: apiError } = await apiGet<{ user?: UserDetail } & UserDetail>(
        `/api/v1/admin/users/${userId}`
      );
      if (data) {
        const u = (data.user || data) as UserDetail;
        setUser(u);
        setEditRole(u.role);
        setEditStatus(u.status || (u.isActive ? 'active' : 'inactive'));
        setEditFirstName(u.firstName);
        setEditLastName(u.lastName);
        setEditEmail(u.email);
      } else if (apiError) {
        setError(apiError.message || t('updateFailed'));
      }
    } catch {
      setError(t('updateNetworkError'));
    } finally {
      setIsLoading(false);
    }
  }, [userId, t]);

  useEffect(() => {
    fetchUser();
  }, [fetchUser]);

  const roleKnown = isKnownRole(user?.role);
  // A status this form does not offer must not be shown as "active"; choosing one of the three repairs it.
  const statusKnown = ['active', 'inactive', 'suspended'].includes(editStatus);

  const handleSave = async () => {
    if (!user) return;
    // If a new password is being set, require the confirmation match.
    if (editPassword && editPassword !== confirmPassword) {
      setSaveMessage({ type: 'error', text: t('passwordMismatch') });
      return;
    }
    // The shared password policy, checked before the request; the rows turn red once this has refused a save.
    if (editPassword && !isStrongPassword(editPassword)) {
      setPasswordTried(true);
      setSaveMessage({ type: 'error', text: t(passwordRefusalKey(editPassword)) });
      return;
    }
    setIsSaving(true);
    setSaveMessage(null);
    const resolvedStatusNow = user.status || (user.isActive ? 'active' : 'inactive');
    try {
      const body: Record<string, unknown> = {
        firstName: editFirstName.trim(),
        lastName: editLastName.trim(),
        email: editEmail.trim().toLowerCase(),
      };
      // Same rule as `role`: a status the super admin did not touch is not re-sent (an unsupported stored status would
      // otherwise be written back as whatever the select happens to show).
      if (editStatus !== resolvedStatusNow) {
        body.status = editStatus;
        body.isActive = editStatus === 'active';
      }
      // `role` goes only when the super admin changed it: a name edit must never write (or re-grant) a role.
      if (roleKnown && editRole !== user.role) body.role = editRole;
      if (editPassword) body.password = editPassword;

      const { data, error: apiError } = await apiPut<{ user?: UserDetail } & UserDetail>(
        `/api/v1/admin/users/${userId}`,
        body
      );
      if (data) {
        const u = (data.user || data) as UserDetail;
        // The phone is read-only here; the write endpoint intentionally omits it.
        setUser({ ...u, registeredPhone: user.registeredPhone });
        setEditRole(u.role);
        setEditStatus(u.status || (u.isActive ? 'active' : 'inactive'));
        setEditFirstName(u.firstName);
        setEditLastName(u.lastName);
        setEditEmail(u.email);
        // Clear the password fields after a successful save so a
        // refresh / second save doesn't accidentally rewrite the
        // hash with the same value or expose the field as
        // pre-filled.
        setEditPassword('');
        setConfirmPassword('');
        // the next password typed starts neutral again (rows turn red only after a refused save)
        setPasswordTried(false);
        setSaveMessage({ type: 'success', text: t('updateSuccess') });
      } else if (apiError) {
        setSaveMessage({
          type: 'error',
          text: apiError.message || t('updateFailed'),
        });
      }
    } catch {
      setSaveMessage({ type: 'error', text: t('updateNetworkError') });
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!user) return;
    setIsDeleting(true);
    try {
      const { error: apiError } = await apiDelete(`/api/v1/admin/users/${userId}`);
      if (apiError) {
        toastError(t('deleteFailed'), apiError.message ?? '');
        setIsDeleting(false);
        return;
      }
      toastSuccess(t('userDeleted'));
      router.push('/users');
    } catch {
      toastError(t('deleteFailed'), t('deleteNetworkError'));
      setIsDeleting(false);
    }
  };

  if (isLoading) {
    return (
      <AdminLayout title={t('loadingTitle')} subtitle={t('loadingSubtitle')}>
        <div className="animate-pulse space-y-6">
          <div className="h-40 bg-muted rounded-md" />
          <div className="h-64 bg-muted rounded-md" />
        </div>
      </AdminLayout>
    );
  }

  if (error || !user) {
    return (
      <AdminLayout title={t('notFoundTitle')} subtitle={t('notFoundSubtitle')}>
        <div className="rounded-md border border-destructive/30 bg-destructive/5 p-6 text-center">
          <p className="text-destructive-ink">{error || t('notFoundMessage')}</p>
          <Link href="/users" className="mt-4 inline-block text-primary hover:underline">
            {t('backToUsers')}
          </Link>
        </div>
      </AdminLayout>
    );
  }

  const resolvedStatus = user.status || (user.isActive ? 'active' : 'inactive');
  const hasChanges =
    (roleKnown && editRole !== user.role) ||
    editStatus !== resolvedStatus ||
    editFirstName.trim() !== user.firstName ||
    editLastName.trim() !== user.lastName ||
    editEmail.trim().toLowerCase() !== user.email.toLowerCase() ||
    editPassword.length > 0;

  return (
    <AdminLayout
      title={accountName(user)}
      subtitle={user.email}
      actions={
        <Link href="/users">
          <Button type="button" variant="outline">
            {t('backToUsers')}
          </Button>
        </Link>
      }
    >
      <div className="grid gap-6 lg:grid-cols-3">
        {/* User Profile Card */}
        <div className="lg:col-span-1">
          <div className="rounded-md border bg-card shadow-sm">
            <div className="border-b p-4">
              <h2 className="font-semibold text-foreground">{t('profile')}</h2>
            </div>
            <div className="p-6 text-center">
              <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-primary/10 text-primary-ink">
                <span className="text-2xl font-bold">{initials(user)}</span>
              </div>
              <h3 className="mt-4 text-lg font-semibold text-foreground">{accountName(user)}</h3>
              <p className="text-sm text-muted-foreground">{user.email}</p>

              <div className="mt-4 flex justify-center">
                <OrderStatusBadge family="user" status={resolvedStatus} />
              </div>

              <div className="mt-6 space-y-3 text-start">
                <div>
                  <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                    {t('role')}
                  </p>
                  <p className="mt-1 font-medium text-foreground">
                    {t(`roleLabels.${roleKnown ? user.role : 'unknown'}`)}
                  </p>
                </div>
                <div>
                  <p className={`${TYPE.ui.cls} font-medium text-muted-foreground`}>
                    {t('registeredPhone')}
                  </p>
                  <p className={`mt-1 ${TYPE.ui.cls} text-foreground`}>
                    {user.registeredPhone ? (
                      <bdi dir="ltr">{user.registeredPhone}</bdi>
                    ) : (
                      t(user.registeredPhone === null ? 'phoneNotProvided' : 'phoneUnavailable')
                    )}
                  </p>
                </div>
                <div>
                  <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                    {t('memberSince')}
                  </p>
                  <p className="mt-1 text-sm text-foreground">{formatDate(user.createdAt)}</p>
                </div>
                <div>
                  <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                    {t('lastLogin')}
                  </p>
                  <p className="mt-1 text-sm text-foreground">{formatDate(user.lastLoginAt)}</p>
                </div>
              </div>
            </div>
          </div>

          {/* Stores */}
          {user.stores && user.stores.length > 0 && (
            <div className="mt-6 rounded-md border bg-card shadow-sm">
              <div className="border-b p-4">
                <h2 className="font-semibold text-foreground">
                  {t('storesCount', { count: user.stores.length })}
                </h2>
              </div>
              <div className="divide-y">
                {user.stores.map(store => (
                  <div key={store.id} className="flex items-center justify-between p-4">
                    <div>
                      <p className="font-medium text-foreground">{store.name}</p>
                      <p className="text-xs text-muted-foreground">{store.slug}</p>
                    </div>
                    <Link
                      href={`/stores/${store.id}`}
                      className="text-sm text-primary hover:underline"
                    >
                      {t('viewStore')}
                    </Link>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="mt-6">
            <LegalAcceptancesPanel userId={userId} />
          </div>
        </div>

        {/* Edit Form */}
        <div className="lg:col-span-2">
          <div className="rounded-md border bg-card shadow-sm">
            <div className="border-b p-4">
              <h2 className="font-semibold text-foreground">{t('editUser')}</h2>
            </div>
            <div className="p-6 space-y-6">
              {/* Identity — now editable. Super-admin needs to fix
                  typos / change emails / rename users without going
                  to Postgres directly. */}
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-sm font-medium text-foreground mb-1">
                    {t('firstName')}
                  </label>
                  <input
                    type="text"
                    value={editFirstName}
                    onChange={e => setEditFirstName(e.target.value)}
                    className={FIELD_CLASSES}
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-foreground mb-1">
                    {t('lastName')}
                  </label>
                  <input
                    type="text"
                    value={editLastName}
                    onChange={e => setEditLastName(e.target.value)}
                    className={FIELD_CLASSES}
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-foreground mb-1">
                  {t('emailAddress')}
                </label>
                <input
                  type="email"
                  value={editEmail}
                  onChange={e => setEditEmail(e.target.value)}
                  className={FIELD_CLASSES}
                />
              </div>

              {/* Set new password — admin-side reset path. Empty
                  fields = leave existing password alone. Doesn't
                  surface the existing hash. */}
              <div className="rounded-md border border-border/60 bg-muted/30 p-4 space-y-3">
                <p className="text-sm font-medium text-foreground">
                  {t('newPasswordSectionTitle')}
                </p>
                <p className="text-xs text-muted-foreground">{t('newPasswordSectionHint')}</p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <input
                    type="password"
                    placeholder={t('newPasswordPlaceholder')}
                    autoComplete="new-password"
                    value={editPassword}
                    onChange={e => setEditPassword(e.target.value)}
                    aria-describedby="edit-password-rules"
                    className={FIELD_CLASSES}
                  />
                  <input
                    type="password"
                    placeholder={t('confirmPasswordPlaceholder')}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={e => setConfirmPassword(e.target.value)}
                    className={FIELD_CLASSES}
                  />
                </div>
                {editPassword && (
                  <PasswordRules
                    id="edit-password-rules"
                    password={editPassword}
                    submitted={passwordTried}
                  />
                )}
                {editPassword && editPassword !== confirmPassword && (
                  <p className="text-xs text-destructive-ink">{t('passwordMismatch')}</p>
                )}
              </div>

              {/* Editable fields */}
              <div>
                <label className="block text-sm font-medium text-foreground mb-1">
                  {t('roleLabel')}
                </label>
                {/* The select shows the user's REAL role. `staff` is a role this form can show but never grant (the
                    API refuses it: staff join a store by invitation), so its option exists only for a staff user.
                    An unsupported role renders as unknown and locks the field: unknown is not "customer". */}
                <select
                  value={roleKnown ? editRole : 'unknown'}
                  onChange={e => setEditRole(e.target.value)}
                  disabled={!roleKnown}
                  className={FIELD_CLASSES}
                >
                  {!roleKnown && (
                    <option value="unknown" disabled>
                      {t('roleOptions.unknown')}
                    </option>
                  )}
                  <option value="customer">{t('roleOptions.customer')}</option>
                  <option value="store_admin">{t('roleOptions.store_admin')}</option>
                  <option value="super_admin">{t('roleOptions.super_admin')}</option>
                  {user.role === 'staff' && <option value="staff">{t('roleOptions.staff')}</option>}
                </select>
                <p className="mt-1 text-xs text-muted-foreground">
                  {!roleKnown
                    ? t('roleUnknownHint')
                    : user.role === 'staff'
                      ? t('roleStaffHint')
                      : t('roleHint')}
                </p>
              </div>

              <div>
                <label className="block text-sm font-medium text-foreground mb-1">
                  {t('accountStatus')}
                </label>
                <select
                  value={statusKnown ? editStatus : 'unknown'}
                  onChange={e => setEditStatus(e.target.value)}
                  className={FIELD_CLASSES}
                >
                  {!statusKnown && (
                    <option value="unknown" disabled>
                      {t('statusUnknownOption')}
                    </option>
                  )}
                  <option value="active">{t('statusActiveOption')}</option>
                  <option value="inactive">{t('statusInactiveOption')}</option>
                  <option value="suspended">{t('statusSuspendedOption')}</option>
                </select>
              </div>

              {/* Status toggle as toggle switch for quick active/inactive */}
              <div className="rounded-md border border-border bg-muted p-4">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="font-medium text-foreground">{t('activeStatus')}</p>
                    <p className="text-sm text-muted-foreground">{t('activeStatusHint')}</p>
                  </div>
                  <Toggle
                    checked={editStatus === 'active'}
                    onChange={on => setEditStatus(on ? 'active' : 'inactive')}
                    label={t('activeStatus')}
                  />
                </div>
              </div>

              {/* Save message */}
              {saveMessage && (
                <div
                  className={`rounded-lg p-4 text-sm ${
                    saveMessage.type === 'success'
                      ? 'bg-success/10 text-success-ink'
                      : 'bg-destructive/5 text-destructive-ink dark:bg-destructive/20 dark:text-destructive-ink'
                  }`}
                >
                  {saveMessage.text}
                </div>
              )}

              <div className="flex items-center justify-between gap-3 border-t border-border pt-6">
                <p className="min-w-0 break-all text-xs text-muted-foreground">
                  {t('userIdLabel')}{' '}
                  <span dir="ltr" className="font-mono" style={{ unicodeBidi: 'isolate' }}>
                    {user.id}
                  </span>
                </p>
                <Button type="button" onClick={handleSave} disabled={isSaving || !hasChanges}>
                  {isSaving ? t('saving') : t('save')}
                </Button>
              </div>

              {/* Danger zone — hard-delete the user. The API refuses
                  for self-deletes, the last super_admin, and store-
                  admins who still own stores; the toast will surface
                  the reason. */}
              <div className="rounded-md border border-destructive/30 bg-destructive/5 p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="font-medium text-destructive-ink">{t('dangerZoneTitle')}</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {t('dangerZoneDescription')}
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    type="button"
                    onClick={() => setShowDeleteConfirm(true)}
                    className="text-destructive-ink"
                  >
                    {t('deleteUserButton')}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {showDeleteConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => !isDeleting && setShowDeleteConfirm(false)}
        >
          <div
            className="w-full max-w-sm rounded-md bg-card p-6 shadow-xl"
            onClick={e => e.stopPropagation()}
          >
            <h2 className="text-lg font-semibold text-foreground">{t('deleteConfirmTitle')}</h2>
            <p className="mt-2 text-sm text-muted-foreground">
              {t.rich('deleteConfirmBody', {
                b: chunks => <strong>{chunks}</strong>,
                name: accountName(user),
                email: user.email,
              })}
            </p>
            <div className="mt-6 flex items-center justify-end gap-3">
              <Button
                type="button"
                variant="outline"
                onClick={() => setShowDeleteConfirm(false)}
                disabled={isDeleting}
              >
                {tCommon('cancel')}
              </Button>
              <Button
                type="button"
                variant="destructive"
                onClick={handleDelete}
                disabled={isDeleting}
                isLoading={isDeleting}
              >
                {isDeleting ? tCommon('deleting') : t('deleteUserButton')}
              </Button>
            </div>
          </div>
        </div>
      )}
    </AdminLayout>
  );
}
